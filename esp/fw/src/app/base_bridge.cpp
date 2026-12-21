#include "app/base_bridge.h"
#include "app/json_lite.h"
#include <string.h>

namespace qcfw {

namespace {

// ------------------------------------------------------------------ tiny JSON writer (no printf family: a key must never reach a formatter)
struct W {
  char* b; size_t cap, n; bool ok; bool need[6]; int depth;
  W(char* buf, size_t c) : b(buf), cap(c), n(0), ok(true), depth(0) { for (bool& x : need) x = false; }
  void ch(char c) { if (n + 1 < cap) b[n] = c; else ok = false; n++; }
  void raw(const char* s) { while (*s) ch(*s++); }
  void comma() { if (need[depth]) ch(','); need[depth] = true; }
  void open(char c) { ch(c); if (depth < 5) depth++; need[depth] = false; }
  void close(char c) { ch(c); if (depth > 0) depth--; }
  void key(const char* k) { comma(); ch('"'); raw(k); raw("\":"); need[depth] = true; pendingKey = true; }
  bool pendingKey = false;
  void elem() { if (pendingKey) pendingKey = false; else comma(); }
  void u(uint64_t v) { elem(); char t[24]; int k = 0; if (!v) t[k++] = '0'; while (v) { t[k++] = (char)('0' + v % 10); v /= 10; } while (k) ch(t[--k]); }
  void i(int64_t v) { elem(); if (v < 0) { ch('-'); uint64_t m = (uint64_t)(-(v + 1)) + 1; char t[24]; int k = 0; while (m) { t[k++] = (char)('0' + m % 10); m /= 10; } while (k) ch(t[--k]); } else { pendingKey = true; u((uint64_t)v); } }
  // exact decimal text of an E7 fixed-point degree value: [-]I.FFFFFFF
  void e7(int32_t v) {
    elem(); int64_t a = v; if (a < 0) { ch('-'); a = -a; }
    pendingKey = true; u((uint64_t)(a / 10000000)); char f[7]; int64_t r = a % 10000000; for (int k = 6; k >= 0; k--) { f[k] = (char)('0' + r % 10); r /= 10; }
    ch('.'); for (int k = 0; k < 7; k++) ch(f[k]);
  }
  void str(const char* s) { elem(); ch('"'); raw(s); ch('"'); }
  void boolean(bool v) { elem(); raw(v ? "true" : "false"); }
  size_t finish() { if (!ok || n >= cap) return 0; b[n] = '\0'; return n; }
};

void code8(uint32_t c, char out[9]) { for (int k = 7; k >= 0; k--) { out[k] = (char)('0' + c % 10); c /= 10; } out[8] = '\0'; }
int16_t clamp16(int v, int lo, int hi) { return (int16_t)(v < lo ? lo : v > hi ? hi : v); }
int roundDiv(int v, int d) { return v >= 0 ? (v + d / 2) / d : -((-v + d / 2) / d); }

bool validFirmwareVersion(const char* s) {
  size_t n = 0;
  for (; s[n]; n++) { const char c = s[n]; if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '+' || c == '-')) return false; }
  return n >= 1 && n <= 40;
}

bool isHex(char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'); }
uint32_t hexv(char c) { return (uint32_t)(c <= '9' ? c - '0' : (c | 0x20) - 'a' + 10); }

// copy a JSON string leaf into a fixed buffer; no escapes allowed (none of the contract fields has one)
bool takeStr(const JsonLeaf& l, char* out, size_t cap) {
  if (l.type != JsonLeaf::STRING || l.hasEscape || l.strLen + 1 > cap) return false;
  memcpy(out, l.str, l.strLen); out[l.strLen] = '\0'; return true;
}
bool takeU32(const JsonLeaf& l, uint32_t lo, uint32_t* out) {
  if (l.type != JsonLeaf::NUMBER || !l.isInt || l.i < (int64_t)lo || l.i > (int64_t)0xFFFFFFFFll) return false;
  *out = (uint32_t)l.i; return true;
}
bool validCode(const char* s) { uint32_t x; return codeToNumber(s, &x); }

// ------------------------------------------------------------------ heartbeat answer
struct HbV : IJsonVisitor {
  HeartbeatReply* o; bool haveTime = false; bool bad = false;
  uint8_t pf[kHbMax] = {0}, cf[kHbMax] = {0};   // bit0 code, bit1 value, bit2 expiry
  int maxP = -1, maxC = -1;
  explicit HbV(HeartbeatReply* r) : o(r) {}
  void leaf(const JsonLeaf& l) override {
    if (jsonPathIs(l, "serverTime")) { char t[40]; haveTime = takeStr(l, t, sizeof t) && parseIsoUtcMs(t, strlen(t), &o->serverTimeMs); bad |= !haveTime; return; }
    if (jsonPathIs(l, "heartbeatIntervalSec")) { uint32_t v; if (takeU32(l, 1, &v)) o->heartbeatIntervalSec = v; else bad = true; return; }
    int k;
    if ((k = jsonIndexedField(l, "pending", "code")) >= 0) { if (k >= (int)kHbMax) { o->truncated = true; return; } if (takeStr(l, o->pending[k].code, kBaseCodeLen) && validCode(o->pending[k].code)) pf[k] |= 1; else bad = true; if (k > maxP) maxP = k; return; }
    if ((k = jsonIndexedField(l, "pending", "cmdSeq")) >= 0) { if (k >= (int)kHbMax) { o->truncated = true; return; } if (takeU32(l, 0, &o->pending[k].cmdSeq)) pf[k] |= 2; else bad = true; if (k > maxP) maxP = k; return; }
    if ((k = jsonIndexedField(l, "pending", "type")) >= 0) { if (k >= (int)kHbMax) return; char t[32]; if (takeStr(l, t, sizeof t)) o->pending[k].commandByte = commandByteOfType(t, strlen(t)); else bad = true; return; }
    if ((k = jsonIndexedField(l, "pending", "argument")) >= 0) { if (k >= (int)kHbMax) return; uint32_t v; if (takeU32(l, 0, &v) && v <= 0xFFFF) o->pending[k].argument = (uint16_t)v; else bad = true; return; }
    if ((k = jsonIndexedField(l, "pending", "expiresAt")) >= 0) { if (k >= (int)kHbMax) return; char t[40]; if (takeStr(l, t, sizeof t) && parseIsoUtcMs(t, strlen(t), &o->pending[k].expiresAtServerMs)) pf[k] |= 4; else bad = true; return; }
    if ((k = jsonIndexedField(l, "cfgChanged", "code")) >= 0) { if (k >= (int)kHbMax) { o->truncated = true; return; } if (takeStr(l, o->cfg[k].code, kBaseCodeLen) && validCode(o->cfg[k].code)) cf[k] |= 1; else bad = true; if (k > maxC) maxC = k; return; }
    if ((k = jsonIndexedField(l, "cfgChanged", "cfgVersion")) >= 0) { if (k >= (int)kHbMax) { o->truncated = true; return; } if (takeU32(l, 1, &o->cfg[k].cfgVersion)) cf[k] |= 2; else bad = true; if (k > maxC) maxC = k; return; }
    if ((k = jsonIndexedField(l, "cfgChanged", "clear")) >= 0) { if (k >= (int)kHbMax) return; if (l.type == JsonLeaf::BOOL) o->cfg[k].clear = l.b; else bad = true; return; }
  }
};

// ------------------------------------------------------------------ other answers
struct TelV : IJsonVisitor {
  TelemetryReply* o;
  explicit TelV(TelemetryReply* r) : o(r) {}
  void leaf(const JsonLeaf& l) override {
    uint32_t v;
    // `nextInterval` / `nextIntervals` are NOT parsed: the base cannot change a collar's cadence over the radio (only via a SET_POLL_SECONDS command)
    if (jsonPathIs(l, "cfg.version") && takeU32(l, 0, &v)) { o->hasCfg = true; o->cfgVersion = v; }
    else if (jsonPathIs(l, "cfg.cleared") && l.type == JsonLeaf::BOOL) o->cleared = l.b;
  }
};

struct GeoV : IJsonVisitor {
  GeofenceReply* o; bool haveVer = false, blobPresent = false, haveB64 = false, haveSize = false, haveCrc = false, bad = false; ParseStatus st = ParseStatus::OK;
  uint32_t size = 0, crc = 0;
  explicit GeoV(GeofenceReply* r) : o(r) {}
  void leaf(const JsonLeaf& l) override {
    uint32_t v;
    if (jsonPathIs(l, "configVersion")) { if (takeU32(l, 0, &v)) { o->configVersion = v; haveVer = true; } else bad = true; }
    else if (jsonPathIs(l, "blob")) { if (l.type != JsonLeaf::NUL) bad = true; }
    else if (jsonPathIs(l, "blob.base64")) {
      blobPresent = true;
      if (l.type != JsonLeaf::STRING || l.hasEscape) { bad = true; return; }
      size_t n = 0;
      if (!base64Decode(l.str, l.strLen, o->blob, sizeof o->blob, &n)) { st = (l.strLen > (sizeof o->blob * 4) / 3 + 4) ? ParseStatus::TOO_BIG : ParseStatus::SYNTAX; return; }
      o->blobLen = (uint16_t)n; haveB64 = true;
    }
    else if (jsonPathIs(l, "blob.sizeBytes")) { blobPresent = true; if (takeU32(l, 0, &size)) haveSize = true; else bad = true; }
    else if (jsonPathIs(l, "blob.crc32")) {
      blobPresent = true;
      if (l.type != JsonLeaf::STRING || l.hasEscape || l.strLen != 8) { bad = true; return; }
      crc = 0; for (size_t i = 0; i < 8; i++) { if (!isHex(l.str[i])) { bad = true; return; } crc = (crc << 4) | hexv(l.str[i]); }
      haveCrc = true;
    }
  }
};

struct CfgV : IJsonVisitor {
  GatewayConfigReply* o; bool bad = false, haveLevel = false; uint8_t f[kHbMax] = {0}; int maxD = -1;
  explicit CfgV(GatewayConfigReply* r) : o(r) {}
  void leaf(const JsonLeaf& l) override {
    uint32_t v;
    if (jsonPathIs(l, "apiLevel")) { if (takeU32(l, 0, &v)) { o->apiLevel = v; haveLevel = true; } else bad = true; return; }
    if (l.type == JsonLeaf::STRING && l.path && strncmp(l.path, "capabilities[", 13) == 0) {
      if (l.strLen == 9 && memcmp(l.str, "batteryMv", 9) == 0) o->caps.batteryMv = true;
      else if (l.strLen == 14 && memcmp(l.str, "protectionWeak", 14) == 0) o->caps.protectionWeak = true;
      else if (l.strLen == 9 && memcmp(l.str, "signalled", 9) == 0) o->caps.signalled = true;   // unknown names are ignored
      return;
    }
    if (jsonPathIs(l, "minIntervalSec")) { if (takeU32(l, 0, &v)) o->minIntervalSec = v; else bad = true; return; }
    int k;
    if ((k = jsonIndexedField(l, "devices", "code")) >= 0) { if (k >= (int)kHbMax) { o->truncated = true; return; } if (takeStr(l, o->dev[k].code, kBaseCodeLen) && validCode(o->dev[k].code)) f[k] |= 1; else bad = true; if (k > maxD) maxD = k; return; }
    if ((k = jsonIndexedField(l, "devices", "cfgVersion")) >= 0) { if (k >= (int)kHbMax) { o->truncated = true; return; } if (takeU32(l, 0, &o->dev[k].cfgVersion)) f[k] |= 2; else bad = true; if (k > maxD) maxD = k; return; }
    if ((k = jsonIndexedField(l, "devices", "hasFence")) >= 0) { if (k >= (int)kHbMax) return; if (l.type == JsonLeaf::BOOL) o->dev[k].hasFence = l.b; else bad = true; return; }
    if ((k = jsonIndexedField(l, "devices", "cleared")) >= 0) { if (k >= (int)kHbMax) return; if (l.type == JsonLeaf::BOOL) o->dev[k].cleared = l.b; else bad = true; return; }
  }
};

bool findIntField(const char* body, size_t len, const char* name, uint32_t* out) {
  const size_t nl = strlen(name);
  for (size_t i = 0; i + nl + 3 < len; i++) {
    if (body[i] != '"' || memcmp(body + i + 1, name, nl) != 0 || body[i + 1 + nl] != '"') continue;
    size_t j = i + nl + 2; while (j < len && (body[j] == ' ' || body[j] == ':')) j++;
    if (j >= len || body[j] < '0' || body[j] > '9') continue;
    uint64_t v = 0; while (j < len && body[j] >= '0' && body[j] <= '9') { v = v * 10 + (uint64_t)(body[j] - '0'); if (v > 0xFFFFFFFFull) return false; j++; }
    *out = (uint32_t)v; return true;
  }
  return false;
}
bool contains(const char* s, size_t n, const char* w) { const size_t m = strlen(w); if (m > n) return false; for (size_t i = 0; i + m <= n; i++) if (memcmp(s + i, w, m) == 0) return true; return false; }
uint32_t clampSec(uint32_t v, uint32_t lo, uint32_t hi) { return v < lo ? lo : v > hi ? hi : v; }

}  // namespace

// ------------------------------------------------------------------ helpers
bool codeToNumber(const char* code, uint32_t* out) {
  if (!code) return false;
  uint32_t v = 0; size_t n = 0;
  for (; code[n]; n++) { if (code[n] < '0' || code[n] > '9' || n >= 8) return false; v = v * 10 + (uint32_t)(code[n] - '0'); }
  if (n != 8) return false;
  if (out) *out = v;
  return true;
}

size_t joinUrl(const char* origin, const char* path, char* out, size_t cap) {
  const size_t a = strlen(origin), b = strlen(path);
  if (a + b + 1 > cap) return 0;
  memcpy(out, origin, a); memcpy(out + a, path, b); out[a + b] = '\0';
  return a + b;
}

uint8_t commandByteOfType(const char* type, size_t n) { return n == 16 && memcmp(type, "SET_POLL_SECONDS", 16) == 0 ? (uint8_t)qc::CMD_SET_POLL_SECONDS : 0; }

bool parseIsoUtcMs(const char* s, size_t n, uint64_t* ms) {
  // YYYY-MM-DDTHH:MM:SS[.f{1,9}]Z
  if (n < 20 || s[4] != '-' || s[7] != '-' || s[10] != 'T' || s[13] != ':' || s[16] != ':') return false;
  auto d2 = [&](size_t i, int* v) { if (s[i] < '0' || s[i] > '9' || s[i + 1] < '0' || s[i + 1] > '9') return false; *v = (s[i] - '0') * 10 + (s[i + 1] - '0'); return true; };
  int y = 0, mo = 0, d = 0, hh = 0, mi = 0, ss = 0, c = 0, e = 0;
  if (!d2(0, &c) || !d2(2, &e)) return false;
  y = c * 100 + e;
  if (!d2(5, &mo) || !d2(8, &d) || !d2(11, &hh) || !d2(14, &mi) || !d2(17, &ss)) return false;
  size_t i = 19; uint32_t frac = 0; int digits = 0;
  if (i < n && s[i] == '.') { i++; while (i < n && s[i] >= '0' && s[i] <= '9') { if (digits < 3) { frac = frac * 10 + (uint32_t)(s[i] - '0'); digits++; } i++; } if (!digits) return false; while (digits < 3) { frac *= 10; digits++; } }
  if (i + 1 != n || s[i] != 'Z') return false;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mi > 59 || ss > 60 || y < 1970) return false;
  static const int dim[12] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
  const bool leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
  if (d > dim[mo - 1] + (mo == 2 && leap ? 1 : 0)) return false;
  const int yy = mo <= 2 ? y - 1 : y; const int era = yy / 400; const int yoe = yy - era * 400;
  const int doy = (153 * (mo + (mo > 2 ? -3 : 9)) + 2) / 5 + d - 1; const int doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  const int64_t days = (int64_t)era * 146097 + doe - 719468;
  *ms = (uint64_t)(days * 86400 + hh * 3600 + mi * 60 + ss) * 1000u + frac;
  return true;
}

bool base64Decode(const char* s, size_t n, uint8_t* out, size_t cap, size_t* outLen) {
  if (n % 4 != 0) return false;
  size_t o = 0;
  for (size_t i = 0; i < n; i += 4) {
    int v[4]; int pad = 0;
    for (int k = 0; k < 4; k++) {
      const char c = s[i + (size_t)k];
      if (c >= 'A' && c <= 'Z') v[k] = c - 'A'; else if (c >= 'a' && c <= 'z') v[k] = c - 'a' + 26; else if (c >= '0' && c <= '9') v[k] = c - '0' + 52;
      else if (c == '+') v[k] = 62; else if (c == '/') v[k] = 63;
      else if (c == '=' && i + 4 == n && k >= 2) { v[k] = 0; pad++; }
      else return false;
      if (pad && c != '=') return false;   // a data character after padding
    }
    const uint32_t t = ((uint32_t)v[0] << 18) | ((uint32_t)v[1] << 12) | ((uint32_t)v[2] << 6) | (uint32_t)v[3];
    const size_t take = 3 - (size_t)pad;
    if (o + take > cap) return false;
    out[o++] = (uint8_t)(t >> 16); if (take > 1) out[o++] = (uint8_t)(t >> 8); if (take > 2) out[o++] = (uint8_t)t;
  }
  *outLen = o;
  return true;
}

// ------------------------------------------------------------------ classification
bool bodyNamesNewAckFields(const char* body, size_t len) {
  if (!body || !contains(body, len, "should not exist")) return false;   // class-validator: "property ackCmdStatus should not exist" (an old DTO); any other 400 is a bad request
  if (contains(body, len, "ackCmdStatus") || contains(body, len, "ackCfgStatus") || contains(body, len, "ackCfg")) return true;
  for (size_t i = 0; i + 4 <= len; i++) {   // \backs\b
    if (memcmp(body + i, "acks", 4) != 0) continue;
    const bool l = i == 0 || !((body[i - 1] >= 'a' && body[i - 1] <= 'z') || (body[i - 1] >= 'A' && body[i - 1] <= 'Z') || (body[i - 1] >= '0' && body[i - 1] <= '9') || body[i - 1] == '_');
    const bool r = i + 4 == len || !((body[i + 4] >= 'a' && body[i + 4] <= 'z') || (body[i + 4] >= 'A' && body[i + 4] <= 'Z') || (body[i + 4] >= '0' && body[i + 4] <= '9') || body[i + 4] == '_');
    if (l && r) return true;
  }
  return false;
}

bool bodyNamesOptionalField(const char* body, size_t len) {
  if (!body || !contains(body, len, "should not exist")) return false;
  return contains(body, len, "batteryMv") || contains(body, len, "protectionWeak") || contains(body, len, "signalled");
}

Verdict classify(HttpResult r, int status, uint32_t retryAfterHeaderSec, const char* body, size_t bodyLen, bool conditionalGet) {
  Verdict v;
  (void)r;   // r only matters when there is no status (status 0 = no response: network error, timeout or TLS failure)
  if (status == 0 || status < 0) { v.action = NetAction::QUEUE; return v; }
  if (status == 200) { v.action = NetAction::OK; return v; }
  if (status == 304) { v.action = conditionalGet ? NetAction::NOT_MODIFIED : NetAction::QUEUE; return v; }
  if (status == 429 || status == 503) {
    uint32_t ra = retryAfterHeaderSec;
    if (ra == 0 && status == 429 && body) findIntField(body, bodyLen, "retryAfterSec", &ra);
    if (ra == 0) ra = status == 429 ? 60 : kRetryAfterDefaultSec;
    v.action = NetAction::RETRY_LATER; v.retryAfterSec = clampSec(ra, 1, kRetryAfterMaxSec); return v;
  }
  if (status == 400) {
    if (body && contains(body, bodyLen, "requires a valid gateway key")) { v.action = NetAction::AUTH; return v; }   // device-auth.guard.ts gatewayOnlyViolation: a revoked / wrong key
    v.action = bodyNamesNewAckFields(body, bodyLen) ? NetAction::OLD_SERVER : bodyNamesOptionalField(body, bodyLen) ? NetAction::OPTIONAL_FIELD : NetAction::DROP; return v;
  }
  if (status == 403 && body && contains(body, bodyLen, "GATEWAY_FORBIDDEN_DEVICE")) { v.action = NetAction::DEVICE_FORBIDDEN; return v; }
  if (status == 401 || status == 403) { v.action = NetAction::AUTH; return v; }
  if (status == 408 || status >= 500 || (status >= 300 && status < 400) || status < 200) { v.action = NetAction::QUEUE; return v; }
  v.action = status >= 400 && status < 500 ? NetAction::DROP : NetAction::QUEUE;
  return v;
}

void HeartbeatTimer::onAnswer(const Verdict& v, bool bodyValid, uint32_t serverIntervalSec) {
  if (v.action == NetAction::OK && bodyValid) {
    failures_ = 0;
    delayMs_ = clampSec(serverIntervalSec ? serverIntervalSec : kHeartbeatDefaultSec, kHeartbeatMinMs / 1000, kHeartbeatMaxSec) * 1000u;
  } else if (v.action == NetAction::RETRY_LATER) {
    const uint32_t ra = v.retryAfterSec * 1000u;
    delayMs_ = delayMs_ > ra ? delayMs_ : ra;            // the server answered: not a failure, but obey Retry-After
  } else {
    if (failures_ < 255) failures_++;
  }
}

// ------------------------------------------------------------------ sample record
uint16_t sampleCrc(const SampleRec& r) {
  const uint8_t* p = (const uint8_t*)&r; uint16_t crc = 0xFFFF;
  for (size_t i = 0; i < sizeof(SampleRec) - 2; i++) { crc ^= (uint16_t)((uint16_t)p[i] << 8); for (int k = 0; k < 8; k++) crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021) : (uint16_t)(crc << 1); }
  return crc;
}
void sampleSeal(SampleRec* r) { r->crc16 = sampleCrc(*r); }
bool sampleVerify(const SampleRec& r) { return r.crc16 == sampleCrc(r); }
bool sampleIsHistory(const SampleRec& s) { return (s.flags & (SampleRec::LATE | SampleRec::ATTEMPTED)) != 0; }

int32_t sampleAgeSec(const SampleRec& s, uint32_t nowMs, uint32_t nowUtcSec) {
  if (s.sampleUtcSec != 0 && nowUtcSec != 0) {
    if (nowUtcSec <= s.sampleUtcSec) return 0;                    // the collar clock is ahead of ours: never negative
    const uint32_t a = nowUtcSec - s.sampleUtcSec; return a > 86400u ? 86400 : (int32_t)a;
  }
  if (!(s.flags & SampleRec::TIME_VALID) || s.ageAtRxSec == kAgeUnknown) return -1;
  uint64_t age = (uint64_t)s.ageAtRxSec + (uint64_t)((qc::elapsedMs(nowMs, s.receivedMs) + 500u) / 1000u);
  return age > 86400u ? 86400 : (int32_t)age;
}
bool sampleGoesAsBackfill(const SampleRec& s, uint32_t nowMs, uint32_t nowUtcSec) {
  if (sampleIsHistory(s)) return true;
  const int32_t a = sampleAgeSec(s, nowMs, nowUtcSec);
  return a < 0 || (uint32_t)a > kBackfillAfterSec;
}

// ------------------------------------------------------------------ builders
size_t buildTelemetryBody(const SampleRec& s, uint32_t nowMs, uint32_t nowUtcSec, bool backfill, const AckAttach* ack, bool legacy, char* out, size_t cap, const BodyCaps* caps) {
  W w(out, cap); char code[9]; code8(s.code, code);
  w.open('{');
  w.key("code"); w.str(code);
  w.key("transport"); w.str("LORA");
  w.key("rssi"); w.i(clamp16(roundDiv(s.rssiDbx10, 10), -150, 0));
  w.key("snr"); w.i(clamp16(roundDiv(s.snrDbx4, 4), -30, 20));
  w.key("seq"); w.u(s.seq);
  w.key("bootId"); w.u(s.bootId);
  if (s.flags & SampleRec::FIX) { w.key("latitude"); w.e7(s.latE7); w.key("longitude"); w.e7(s.lonE7); w.key("accuracy"); w.u(s.accuracyM); }
  if (s.flags & SampleRec::HAS_CFG) { w.key("cfgVersion"); w.u(s.cfgVersion); }
  if (ack && ack->hasCmd) { w.key("ackCmd"); w.u(ack->ackCmd); if (!legacy) { w.key("ackCmdStatus"); w.u(ack->ackCmdStatus); } }
  if (ack && ack->hasCfg && !legacy) { w.key("ackCfg"); w.u(ack->ackCfg); w.key("ackCfgStatus"); w.u(ack->ackCfgStatus); }
  if (caps && caps->batteryMv && s.batteryMv >= 2500 && s.batteryMv <= 4500) { w.key("batteryMv"); w.u(s.batteryMv); }
  if (caps && caps->protectionWeak) { w.key("protectionWeak"); w.boolean((s.flags & SampleRec::WEAK) != 0); }
  if (caps && caps->signalled) { w.key("signalled"); w.boolean((s.flags & SampleRec::SIGNALLED) != 0); }
  const int32_t age = sampleAgeSec(s, nowMs, nowUtcSec);
  if (age < 0) { w.key("timeValid"); w.boolean(false); } else { w.key("ageSec"); w.u((uint32_t)age); }
  if (backfill) { w.key("backfill"); w.boolean(true); }
  w.close('}');
  return w.finish();
}

size_t buildHeartbeatBody(const HeartbeatIn& in, char* out, size_t cap) {
  if (!validFirmwareVersion(in.firmwareVersion)) return 0;
  W w(out, cap);
  w.open('{');
  w.key("firmwareVersion"); w.str(in.firmwareVersion);
  w.key("backhaul"); w.str("WIFI");
  if (in.hasBackhaulRssi) { w.key("backhaulRssi"); w.i(clamp16(in.rssiBackhaul, -150, 0)); }
  w.key("uptimeSec"); w.u(in.uptimeSec > 315360000u ? 315360000u : in.uptimeSec);
  w.key("queueDepth"); w.u(in.queueDepth > 100000u ? 100000u : in.queueDepth);
  int64_t sk = in.clockSkewMs; if (sk > 86400000) sk = 86400000; if (sk < -86400000) sk = -86400000;
  w.key("clockSkewMs"); w.i(sk);
  w.key("heard"); w.open('['); w.pendingKey = false; w.need[w.depth] = false;
  size_t nh = in.nHeard > kMaxHeard ? kMaxHeard : in.nHeard;
  for (size_t i = 0; i < nh; i++) {
    const HeardRec& h = in.heard[i]; uint32_t c;
    if (!codeToNumber(h.code, &c)) continue;
    w.elem(); w.open('{');
    w.key("code"); w.str(h.code);
    w.key("rssi"); w.i(clamp16(roundDiv(h.rssiDbx10, 10), -150, 0));
    w.key("snr"); w.i(clamp16(roundDiv(h.snrDbx4, 4), -30, 20));
    uint32_t age = (qc::elapsedMs(in.nowMs, h.atMs) + 500u) / 1000u; if (age > 86400u) age = 86400u;
    w.key("ageSec"); w.u(age);
    w.close('}');
  }
  w.close(']');
  w.key("unknownHeard"); w.open('['); w.close(']');   // a collar id of an unauthenticated frame is not a device code: nothing to report
  if (!in.legacy && in.nAcks && in.radio && in.ackIdx) {
    w.key("acks"); w.open('['); w.pendingKey = false; w.need[w.depth] = false;
    size_t na = in.nAcks > kMaxAcksPerHeartbeat ? kMaxAcksPerHeartbeat : in.nAcks;
    for (size_t i = 0; i < na; i++) {
      const qc::BaseOutcome& o = in.radio->outcomeAt(in.ackIdx[i]);
      const qc::BaseCollar* c = in.radio->collar(o.slot);
      if (!c) continue;
      w.elem(); w.open('{');
      w.key("code"); w.str(c->code);
      if (o.isCfg) { w.key("ackCfg"); w.u(o.ackId); w.key("ackCfgStatus"); w.u(o.ackStatus); }
      else { w.key("ackCmd"); w.u(o.ackId); w.key("ackCmdStatus"); w.u(o.ackStatus); }
      if (o.hasCfgVersion) { w.key("cfgVersion"); w.u(o.cfgVersion); }
      w.key("bootId"); w.u(o.bootId); w.key("txSeq"); w.u(o.txSeq);
      w.close('}');
    }
    w.close(']');
  }
  w.close('}');
  return w.finish();
}

// ------------------------------------------------------------------ parsers
// field-wise reset: "*out = Reply()" would build a ~1.5 KB temporary on the stack (limit 1024 B)
static void resetReply(HeartbeatReply* o) {
  o->serverTimeMs = 0; o->heartbeatIntervalSec = kHeartbeatDefaultSec; o->nPending = o->nCfg = 0; o->truncated = false;
  for (size_t i = 0; i < kHbMax; i++) { o->pending[i].code[0] = 0; o->pending[i].cmdSeq = 0; o->pending[i].commandByte = 0; o->pending[i].argument = 0; o->pending[i].expiresAtServerMs = 0;
    o->cfg[i].code[0] = 0; o->cfg[i].cfgVersion = 0; o->cfg[i].clear = false; }
}
static void resetReply(GatewayConfigReply* o) {
  o->apiLevel = 0; o->minIntervalSec = 0; o->nDevices = 0; o->truncated = false; o->caps = BodyCaps();
  for (size_t i = 0; i < kHbMax; i++) { o->dev[i].code[0] = 0; o->dev[i].cfgVersion = 0; o->dev[i].hasFence = false; o->dev[i].cleared = false; }
}
ParseStatus parseHeartbeatResponse(const char* body, size_t len, HeartbeatReply* out) {
  resetReply(out);
  HbV v(out);
  if (jsonParse(body, len, &v) != JsonStatus::OK) return ParseStatus::SYNTAX;
  if (v.bad) return ParseStatus::RANGE;
  if (!v.haveTime) return ParseStatus::MISSING;
  for (int i = 0; i <= v.maxP && i < (int)kHbMax; i++) if (v.pf[i] != 7) return ParseStatus::MISSING;
  for (int i = 0; i <= v.maxC && i < (int)kHbMax; i++) if (v.cf[i] != 3) return ParseStatus::MISSING;
  out->nPending = (size_t)(v.maxP + 1); out->nCfg = (size_t)(v.maxC + 1);
  return ParseStatus::OK;
}

ParseStatus parseTelemetryResponse(const char* body, size_t len, TelemetryReply* out) {
  *out = TelemetryReply();
  TelV v(out);
  return jsonParse(body, len, &v) == JsonStatus::OK ? ParseStatus::OK : ParseStatus::SYNTAX;
}

ParseStatus parseGeofenceResponse(const char* body, size_t len, GeofenceReply* out) {
  out->configVersion = 0; out->hasBlob = false; out->blobLen = 0;
  GeoV v(out);
  if (jsonParse(body, len, &v) != JsonStatus::OK) return ParseStatus::SYNTAX;
  if (v.st != ParseStatus::OK) return v.st;
  if (v.bad || !v.haveVer) return v.bad ? ParseStatus::RANGE : ParseStatus::MISSING;
  if (!v.blobPresent) return ParseStatus::OK;                      // no blob: a cleared / absent fence
  if (!v.haveB64 || !v.haveSize || !v.haveCrc) return ParseStatus::MISSING;
  if (v.size != out->blobLen || out->blobLen < qc::kBlobFixed || out->blobLen > qc::kMaxBlob) return ParseStatus::TOO_BIG;
  if (qc::crc32(out->blob, out->blobLen) != v.crc) { out->blobLen = 0; return ParseStatus::CRC; }
  out->hasBlob = true;
  return ParseStatus::OK;
}

ParseStatus parseGatewayConfig(const char* body, size_t len, GatewayConfigReply* out) {
  resetReply(out);
  CfgV v(out);
  if (jsonParse(body, len, &v) != JsonStatus::OK) return ParseStatus::SYNTAX;
  if (v.bad) return ParseStatus::RANGE;
  if (!v.haveLevel) return ParseStatus::MISSING;
  for (int i = 0; i <= v.maxD && i < (int)kHbMax; i++) if (v.f[i] != 3) return ParseStatus::MISSING;
  out->nDevices = (size_t)(v.maxD + 1);
  return ParseStatus::OK;
}

}  // namespace qcfw
