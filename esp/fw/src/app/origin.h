// Server origin rules (plan 4.6): only an ORIGIN is stored (scheme://host[:port]); API paths are constants in base_bridge. constexpr on purpose,
// so that a bad QC_SERVER_ORIGIN fails the BUILD (static_assert in server_origin.h) and the same function guards a run-time override.
//   https:// always. http:// only in the bench environment and only to a private/loopback IPv4 address.
//   No path (not even "/"), no query, no fragment, no user info; host = [A-Za-z0-9.-] without empty labels; port 1..65535.
#pragma once
#include <stddef.h>
#include <stdint.h>
namespace qcfw {

constexpr size_t kOriginMax = 96;

enum class OriginStatus : uint8_t { OK, EMPTY, TOO_LONG, SCHEME, HTTP_NOT_ALLOWED, USERINFO, HAS_PATH, HAS_QUERY, BAD_HOST, BAD_PORT };

namespace detail {
constexpr size_t len(const char* s) { size_t n = 0; while (s[n]) n++; return n; }
constexpr bool starts(const char* s, const char* p) { size_t i = 0; while (p[i]) { if (s[i] != p[i]) return false; i++; } return true; }
constexpr bool isHostChar(char c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '.'; }
// a.b.c.d with every part 0..255, no leading garbage; fills p[4]
constexpr bool ipv4(const char* h, size_t n, int* p) {
  size_t i = 0; int part = 0;
  for (; part < 4; part++) {
    if (i >= n || h[i] < '0' || h[i] > '9') return false;
    int v = 0; size_t digits = 0;
    while (i < n && h[i] >= '0' && h[i] <= '9') { v = v * 10 + (h[i] - '0'); i++; digits++; if (v > 255 || digits > 3) return false; }
    p[part] = v;
    if (part < 3) { if (i >= n || h[i] != '.') return false; i++; }
  }
  return i == n;
}
constexpr bool privateIpv4(const int* p) { return p[0] == 10 || p[0] == 127 || (p[0] == 172 && p[1] >= 16 && p[1] <= 31) || (p[0] == 192 && p[1] == 168); }
}  // namespace detail

constexpr OriginStatus validateOrigin(const char* s, bool benchEnv) {
  if (s == nullptr || s[0] == '\0') return OriginStatus::EMPTY;
  const size_t total = detail::len(s);
  if (total > kOriginMax) return OriginStatus::TOO_LONG;
  bool https = false;
  size_t i = 0;
  if (detail::starts(s, "https://")) { https = true; i = 8; }
  else if (detail::starts(s, "http://")) { i = 7; }
  else return OriginStatus::SCHEME;
  const size_t hs = i;
  size_t he = hs;
  while (he < total && s[he] != ':' && s[he] != '/' && s[he] != '?' && s[he] != '#' && s[he] != '@') he++;
  if (he < total && s[he] == '@') return OriginStatus::USERINFO;
  for (size_t k = hs; k < total; k++) if (s[k] == '@') return OriginStatus::USERINFO;   // user info before a later ':' or '/' as well
  if (he == hs) return OriginStatus::BAD_HOST;
  if (s[hs] == '.' || s[hs] == '-' || s[he - 1] == '.' || s[he - 1] == '-') return OriginStatus::BAD_HOST;
  for (size_t k = hs; k < he; k++) { if (!detail::isHostChar(s[k])) return OriginStatus::BAD_HOST; if (s[k] == '.' && k + 1 < he && s[k + 1] == '.') return OriginStatus::BAD_HOST; }
  size_t p = he;
  if (p < total && s[p] == ':') {
    p++; if (p >= total) return OriginStatus::BAD_PORT;
    unsigned v = 0; size_t digits = 0;
    while (p < total && s[p] >= '0' && s[p] <= '9') { v = v * 10 + (unsigned)(s[p] - '0'); p++; digits++; if (v > 65535) return OriginStatus::BAD_PORT; }
    if (digits == 0 || v == 0) return OriginStatus::BAD_PORT;
  }
  if (p < total) return s[p] == '?' || s[p] == '#' ? OriginStatus::HAS_QUERY : s[p] == '/' ? OriginStatus::HAS_PATH : OriginStatus::BAD_PORT;
  if (!https) {
    int ip[4] = {0, 0, 0, 0};
    if (!benchEnv || !detail::ipv4(s + hs, he - hs, ip) || !detail::privateIpv4(ip)) return OriginStatus::HTTP_NOT_ALLOWED;
  }
  return OriginStatus::OK;
}

// A placeholder host (RFC 2606 ".invalid"): fine for a compile-only build, refused in a release build.
constexpr bool originIsPlaceholder(const char* s) {
  const size_t n = detail::len(s);
  size_t i = 0;
  while (i + 2 < n && !(s[i] == ':' && s[i + 1] == '/' && s[i + 2] == '/')) i++;
  if (i + 2 >= n) return false;
  i += 3;
  size_t he = i;
  while (he < n && s[he] != ':' && s[he] != '/') he++;
  const char* t = ".invalid";
  const size_t m = detail::len(t);
  if (he - i < m) return false;
  for (size_t k = 0; k < m; k++) { char ch = s[he - m + k]; if (ch >= 'A' && ch <= 'Z') ch = (char)(ch - 'A' + 'a'); if (ch != t[k]) return false; }   // host names are case-insensitive
  return true;
}

}  // namespace qcfw
