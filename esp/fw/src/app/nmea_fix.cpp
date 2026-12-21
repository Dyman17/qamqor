#include "nmea_fix.h"
namespace qcfw {
namespace {
size_t split(char* s, char** f, size_t maxF) {
  size_t n = 0; f[n++] = s;
  for (char* p = s; *p && n < maxF; p++) if (*p == ',') { *p = '\0'; f[n++] = p + 1; }
  return n;
}
bool isDigit(char c) { return c >= '0' && c <= '9'; }
// "123.456" -> value scaled by 10^scale (truncating extra digits); false on garbage / empty
bool scaled(const char* s, int scale, int64_t* out) {
  if (!s || !*s) return false;
  int64_t v = 0; int frac = -1; bool any = false;
  for (const char* p = s; *p; p++) {
    if (*p == '.') { if (frac >= 0) return false; frac = 0; continue; }
    if (!isDigit(*p)) return false;
    any = true;
    if (frac < 0) { v = v * 10 + (*p - '0'); if (v > (int64_t)1e12) return false; }
    else if (frac < scale) { v = v * 10 + (*p - '0'); frac++; }
  }
  if (!any) return false;
  for (int i = (frac < 0 ? 0 : frac); i < scale; i++) v *= 10;
  *out = v; return true;
}
// hhmmss[.ff] -> key in 1/100 s (hhmmss * 100 + ff); the fraction is part of the key so >1 Hz epochs differ
bool timeField(const char* s, uint32_t* key, int* h, int* m, int* sec) {
  if (!s || strlen(s) < 6) return false;
  for (int i = 0; i < 6; i++) if (!isDigit(s[i])) return false;
  *h = (s[0] - '0') * 10 + (s[1] - '0'); *m = (s[2] - '0') * 10 + (s[3] - '0'); *sec = (s[4] - '0') * 10 + (s[5] - '0');
  if (*h > 23 || *m > 59 || *sec > 60) return false;
  uint32_t ff = 0;
  if (s[6] == '.') { int digits = 0; for (const char* p = s + 7; *p && digits < 2; p++, digits++) { if (!isDigit(*p)) return false; ff = ff * 10 + (uint32_t)(*p - '0'); } if (digits == 1) ff *= 10; }
  else if (s[6] != '\0') return false;
  *key = (uint32_t)(*h * 10000 + *m * 100 + *sec) * 100u + ff; return true;
}
int hexv(char c) { return c >= '0' && c <= '9' ? c - '0' : c >= 'A' && c <= 'F' ? c - 'A' + 10 : c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1; }
}  // namespace

bool NmeaFixBuilder::checksumOk(const char* l, size_t n) {
  if (n < 5 || l[0] != '$') return false;
  size_t star = 0; bool found = false;
  for (size_t i = n; i-- > 1;) if (l[i] == '*') { star = i; found = true; break; }
  if (!found || star + 3 != n) return false;
  uint8_t x = 0; for (size_t i = 1; i < star; i++) x ^= (uint8_t)l[i];
  const int a = hexv(l[star + 1]), b = hexv(l[star + 2]);
  return a >= 0 && b >= 0 && x == (uint8_t)(a * 16 + b);
}

bool NmeaFixBuilder::parseLatLonE7(const char* v, char hemi, bool lon, int32_t* out) {
  const int degDigits = lon ? 3 : 2;
  if (!v || strlen(v) < (size_t)degDigits + 3) return false;
  int deg = 0;
  for (int i = 0; i < degDigits; i++) { if (!isDigit(v[i])) return false; deg = deg * 10 + (v[i] - '0'); }
  int64_t min5;                                         // minutes x 1e5
  if (!scaled(v + degDigits, 5, &min5) || min5 >= 60 * 100000) return false;
  if (deg > (lon ? 180 : 90)) return false;
  int64_t e7 = (int64_t)deg * 10000000 + (min5 * 5 + 1) / 3;
  if (e7 > (lon ? 1800000000LL : 900000000LL)) return false;
  const char neg = lon ? 'W' : 'S', pos = lon ? 'E' : 'N';
  if (hemi == neg) e7 = -e7; else if (hemi != pos) return false;
  *out = (int32_t)e7; return true;
}

bool NmeaFixBuilder::daysToUtc(int y, int m, int d, int hh, int mm, int ss, uint32_t* out) {
  if (y < 1970 || y > 2105 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  static const int dim[12] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
  const bool leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
  if (d > dim[m - 1] + ((m == 2 && leap) ? 1 : 0)) return false;
  int64_t days = 0;
  for (int yy = 1970; yy < y; yy++) days += ((yy % 4 == 0 && yy % 100 != 0) || yy % 400 == 0) ? 366 : 365;
  for (int mo = 1; mo < m; mo++) days += dim[mo - 1] + ((mo == 2 && leap) ? 1 : 0);
  days += d - 1;
  const int64_t t = days * 86400 + hh * 3600 + mm * 60 + (ss > 59 ? 59 : ss);
  if (t > 0xFFFFFFFFLL) return false;
  *out = (uint32_t)t; return true;
}

void NmeaFixBuilder::reset() {
  const bool hu = haveUtc_; const uint32_t lu = lastUtc_, cu = candUtc_, cc = candCount_, bc = badChecksum_, ov = overlong_, st = stuck_, uj = utcJumps_;
  *this = NmeaFixBuilder();
  haveUtc_ = hu; lastUtc_ = lu; candUtc_ = cu; candCount_ = cc; badChecksum_ = bc; overlong_ = ov; stuck_ = st; utcJumps_ = uj;
}

void NmeaFixBuilder::feed(const uint8_t* d, size_t n, uint32_t nowMs) {
  for (size_t i = 0; i < n; i++) {
    const char c = (char)d[i];
    if (c == '$') { len_ = 0; overflow_ = false; buf_[len_++] = c; continue; }
    if (len_ == 0) continue;                                   // noise before a '$'
    if (c == '\r' || c == '\n') {
      if (overflow_) overlong_++;
      else if (len_ > 1) { buf_[len_] = '\0'; line(buf_, len_, nowMs); }
      len_ = 0; overflow_ = false; continue;
    }
    if (len_ >= kMaxLine) { overflow_ = true; continue; }
    buf_[len_++] = c;
  }
}

bool NmeaFixBuilder::poll(NmeaEpoch* out, uint32_t nowMs) {
  if (cur_.open && cur_.gga && !cur_.rmc && (uint32_t)(nowMs - cur_.ggaAtMs) >= kCloseAfterMs) close();
  if (!pending_ || !out) return false;
  *out = out_; pending_ = false; return true;
}

// 3 consecutive consistent epochs make a new base; returns true when this epoch's UTC may be used
bool NmeaFixBuilder::utcAccepted(uint32_t utc) {
  if (!haveUtc_) { haveUtc_ = true; lastUtc_ = utc; candCount_ = 0; return true; }
  if (utc >= lastUtc_ && utc - lastUtc_ <= 86400u) { lastUtc_ = utc; candCount_ = 0; return true; }
  utcJumps_++;
  if (candCount_ > 0 && utc >= candUtc_ && utc - candUtc_ <= 1u) candCount_++; else candCount_ = 1;
  candUtc_ = utc;
  if (candCount_ >= kRebaseEpochs) { lastUtc_ = utc; candCount_ = 0; return true; }
  return false;
}

void NmeaFixBuilder::close() {
  if (!cur_.open) return;
  const Open o = cur_; cur_ = Open();
  if (!o.gga) return;                                          // an RMC without a GGA carries no position
  if (haveLast_ && o.key == lastKey_) { stuck_++; return; }    // same time (with fraction) again: a repeated epoch
  haveLast_ = true; lastKey_ = o.key;
  NmeaEpoch e; e.fix = o.fix; e.fix.fixMs = o.ggaAtMs;
  bool ok = o.ggaOk;
  if (o.rmc && !o.rmcActive) ok = false;                       // RMC V invalidates the epoch's fix
  if (o.rmc && ok) e.fix.speedKmh = o.speedKmh;
  if (ok && o.rmc && o.rmcDate) {
    if (utcAccepted(o.rmcUtc)) { e.utcValid = true; e.utcSec = o.rmcUtc; }
    else ok = false;                                           // suspicious time: do not trust this epoch's position either
  }
  if (!ok) { e.fix.valid = false; e.utcValid = false; e.fix.latE7 = 0; e.fix.lonE7 = 0; e.fix.speedKmh = 0; }
  else e.fix.valid = true;
  out_ = e; pending_ = true;
}

void NmeaFixBuilder::sentence(uint32_t key, uint32_t nowMs) {
  (void)nowMs;
  if (cur_.open && cur_.key != key) close();
  if (!cur_.open) { cur_ = Open(); cur_.open = true; cur_.key = key; }
  if (stage_.gga) { cur_.gga = true; cur_.ggaOk = stage_.ggaOk; cur_.fix = stage_.fix; cur_.ggaAtMs = stage_.ggaAtMs; }
  if (stage_.rmc) { cur_.rmc = true; cur_.rmcActive = stage_.rmcActive; cur_.rmcDate = stage_.rmcDate; cur_.rmcUtc = stage_.rmcUtc; cur_.speedKmh = stage_.speedKmh; }
  if (cur_.gga && cur_.rmc) close();
}

void NmeaFixBuilder::line(const char* s, size_t n, uint32_t nowMs) {
  if (!checksumOk(s, n)) { badChecksum_++; return; }
  char body[kMaxLine + 1]; memcpy(body, s + 1, n - 4); body[n - 4] = '\0';   // between '$' and '*'
  char* f[20]; const size_t nf = split(body, f, 20);
  if (strlen(f[0]) != 5) return;
  const char* kind = f[0] + 2;                                  // talker (2) + type (3)
  stage_ = Open();
  uint32_t key; int h, m, sec;
  if (strcmp(kind, "RMC") == 0 && nf >= 10) {
    if (!timeField(f[1], &key, &h, &m, &sec)) return;
    stage_.rmc = true; stage_.rmcActive = f[2][0] == 'A';
    const char* date = f[9];
    bool dateOk = strlen(date) >= 6;
    for (int i = 0; dateOk && i < 6; i++) if (!isDigit(date[i])) dateOk = false;
    if (dateOk) {
      const int dd = (date[0] - '0') * 10 + (date[1] - '0'), mo = (date[2] - '0') * 10 + (date[3] - '0'), yy = 2000 + (date[4] - '0') * 10 + (date[5] - '0');
      stage_.rmcDate = daysToUtc(yy, mo, dd, h, m, sec, &stage_.rmcUtc);
    }
    int64_t knots; stage_.speedKmh = scaled(f[7], 3, &knots) ? (float)knots * 1.852f / 1000.0f : 0.0f;
    if (!stage_.rmcDate) stage_.rmcActive = false;               // no usable date: the epoch cannot carry time
    sentence(key, nowMs);
  } else if (strcmp(kind, "GSA") == 0 && nf >= 3) {
    gsaNoFix_ = f[2][0] == '1'; gsaAtMs_ = nowMs;
  } else if (strcmp(kind, "GGA") == 0 && nf >= 10) {
    if (!timeField(f[1], &key, &h, &m, &sec)) return;
    int64_t q = 0, sats = 0, hdop100 = 0; int32_t lat = 0, lon = 0;
    const bool quality = scaled(f[6], 0, &q) && (q == 1 || q == 2 || q == 4 || q == 5);   // 0,3,6,7,8 are not a usable position fix
    bool ok = quality && parseLatLonE7(f[2], f[3][0], false, &lat) && parseLatLonE7(f[4], f[5][0], true, &lon);
    if (scaled(f[7], 0, &sats) && sats >= 0 && sats <= 255) stage_.fix.sats = (uint8_t)sats; else ok = false;
    if (scaled(f[8], 2, &hdop100) && hdop100 > 0) { stage_.fix.hdop = (float)hdop100 / 100.0f; stage_.fix.accuracyM = stage_.fix.hdop * 5.0f; } else ok = false;
    if (gsaNoFix_ && (uint32_t)(nowMs - gsaAtMs_) < 3000) ok = false;   // a recent GSA mode 1 (no fix) overrides the GGA
    stage_.gga = true; stage_.ggaOk = ok; stage_.ggaAtMs = nowMs;
    if (ok) { stage_.fix.latE7 = lat; stage_.fix.lonE7 = lon; }
    sentence(key, nowMs);
  }
}

}  // namespace qcfw
