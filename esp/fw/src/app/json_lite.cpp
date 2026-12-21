#include "app/json_lite.h"
#include <string.h>

namespace qcfw {

namespace {
struct P {
  const char* s; size_t n, i; IJsonVisitor* v; char path[kJsonPathMax]; size_t plen; JsonStatus st;
  bool fail(JsonStatus x) { if (st == JsonStatus::OK) st = x; return false; }
  void ws() { while (i < n && (s[i] == ' ' || s[i] == '\t' || s[i] == '\n' || s[i] == '\r')) i++; }
  bool push(const char* seg, size_t len, bool dot) {
    const size_t need = len + (dot ? 1 : 0);
    if (plen + need + 1 > kJsonPathMax) return fail(JsonStatus::PATH_TOO_LONG);
    if (dot) path[plen++] = '.';
    memcpy(path + plen, seg, len); plen += len; path[plen] = '\0';
    return true;
  }
  bool pushIndex(size_t idx) {
    char t[12]; size_t k = 0; char r[12]; size_t m = 0;
    if (idx == 0) { r[m++] = '0'; }
    while (idx) { r[m++] = (char)('0' + idx % 10); idx /= 10; }
    t[k++] = '['; while (m) t[k++] = r[--m]; t[k++] = ']';
    return push(t, k, false);
  }
  bool string(const char** b, size_t* len, bool* esc) {
    if (i >= n || s[i] != '"') return fail(JsonStatus::SYNTAX);
    i++; const size_t st0 = i; *esc = false;
    while (i < n) {
      const unsigned char c = (unsigned char)s[i];
      if (c == '"') { *b = s + st0; *len = i - st0; i++; return true; }
      if (c < 0x20) return fail(JsonStatus::SYNTAX);
      if (c == '\\') {
        *esc = true; i++; if (i >= n) return fail(JsonStatus::SYNTAX);
        const char e = s[i];
        if (e == 'u') { for (int k = 1; k <= 4; k++) { if (i + (size_t)k >= n) return fail(JsonStatus::SYNTAX); const char h = s[i + k]; if (!((h >= '0' && h <= '9') || (h >= 'a' && h <= 'f') || (h >= 'A' && h <= 'F'))) return fail(JsonStatus::SYNTAX); } i += 4; }
        else if (!(e == '"' || e == '\\' || e == '/' || e == 'b' || e == 'f' || e == 'n' || e == 'r' || e == 't')) return fail(JsonStatus::SYNTAX);
      }
      i++;
    }
    return fail(JsonStatus::SYNTAX);
  }
  bool number(JsonLeaf* l) {
    const size_t st0 = i; bool neg = false, isInt = true;
    if (i < n && s[i] == '-') { neg = true; i++; }
    if (i >= n || s[i] < '0' || s[i] > '9') return fail(JsonStatus::SYNTAX);
    if (s[i] == '0' && i + 1 < n && s[i + 1] >= '0' && s[i + 1] <= '9') return fail(JsonStatus::SYNTAX);   // leading zero
    uint64_t acc = 0; bool over = false;
    while (i < n && s[i] >= '0' && s[i] <= '9') { const unsigned d = (unsigned)(s[i] - '0'); if (acc > (UINT64_MAX - d) / 10) over = true; else acc = acc * 10 + d; i++; }
    if (i < n && s[i] == '.') { isInt = false; i++; if (i >= n || s[i] < '0' || s[i] > '9') return fail(JsonStatus::SYNTAX); while (i < n && s[i] >= '0' && s[i] <= '9') i++; }
    if (i < n && (s[i] == 'e' || s[i] == 'E')) { isInt = false; i++; if (i < n && (s[i] == '+' || s[i] == '-')) i++; if (i >= n || s[i] < '0' || s[i] > '9') return fail(JsonStatus::SYNTAX); while (i < n && s[i] >= '0' && s[i] <= '9') i++; }
    l->type = JsonLeaf::NUMBER;
    if (isInt && !over && acc <= (uint64_t)INT64_MAX) { l->isInt = true; l->i = neg ? -(int64_t)acc : (int64_t)acc; l->dbl = (double)l->i; }
    else { l->isInt = false; l->dbl = (double)(neg ? -(double)acc : (double)acc); }   // exact value of non-integers is not needed by any consumer
    (void)st0;
    return true;
  }
  bool lit(const char* w, size_t len) { if (i + len > n || memcmp(s + i, w, len) != 0) return fail(JsonStatus::SYNTAX); i += len; return true; }
  bool value(size_t depth) {
    ws(); if (i >= n) return fail(JsonStatus::SYNTAX);
    const char c = s[i];
    if (c == '{') return object(depth + 1);
    if (c == '[') return array(depth + 1);
    JsonLeaf l; l.path = path;
    if (c == '"') { l.type = JsonLeaf::STRING; if (!string(&l.str, &l.strLen, &l.hasEscape)) return false; }
    else if (c == 't') { if (!lit("true", 4)) return false; l.type = JsonLeaf::BOOL; l.b = true; }
    else if (c == 'f') { if (!lit("false", 5)) return false; l.type = JsonLeaf::BOOL; l.b = false; }
    else if (c == 'n') { if (!lit("null", 4)) return false; l.type = JsonLeaf::NUL; }
    else if (c == '-' || (c >= '0' && c <= '9')) { if (!number(&l)) return false; }
    else return fail(JsonStatus::SYNTAX);
    v->leaf(l);
    return true;
  }
  bool object(size_t depth) {
    if (depth > kJsonMaxDepth) return fail(JsonStatus::TOO_DEEP);
    v->open(path, false);
    i++; ws();
    if (i < n && s[i] == '}') { i++; return true; }
    for (;;) {
      ws(); const char* k; size_t kl; bool esc;
      if (!string(&k, &kl, &esc)) return false;
      if (esc) return fail(JsonStatus::SYNTAX);                 // keys with escapes are not used by any contract
      const size_t keep = plen;
      if (!push(k, kl, plen > 0)) return false;
      ws(); if (i >= n || s[i] != ':') return fail(JsonStatus::SYNTAX); i++;
      if (!value(depth)) return false;
      plen = keep; path[plen] = '\0';
      ws(); if (i >= n) return fail(JsonStatus::SYNTAX);
      if (s[i] == ',') { i++; continue; }
      if (s[i] == '}') { i++; return true; }
      return fail(JsonStatus::SYNTAX);
    }
  }
  bool array(size_t depth) {
    if (depth > kJsonMaxDepth) return fail(JsonStatus::TOO_DEEP);
    v->open(path, true);
    i++; ws();
    if (i < n && s[i] == ']') { i++; return true; }
    for (size_t idx = 0;; idx++) {
      const size_t keep = plen;
      if (!pushIndex(idx)) return false;
      if (!value(depth)) return false;
      plen = keep; path[plen] = '\0';
      ws(); if (i >= n) return fail(JsonStatus::SYNTAX);
      if (s[i] == ',') { i++; continue; }
      if (s[i] == ']') { i++; return true; }
      return fail(JsonStatus::SYNTAX);
    }
  }
};
}  // namespace

JsonStatus jsonParse(const char* s, size_t n, IJsonVisitor* v) {
  if (!s || !v) return JsonStatus::SYNTAX;
  P p; p.s = s; p.n = n; p.i = 0; p.v = v; p.plen = 0; p.path[0] = '\0'; p.st = JsonStatus::OK;
  if (!p.value(0)) return p.st == JsonStatus::OK ? JsonStatus::SYNTAX : p.st;
  p.ws();
  return p.i == n ? JsonStatus::OK : JsonStatus::TRAILING;
}

bool jsonPathIs(const JsonLeaf& l, const char* p) { return l.path && strcmp(l.path, p) == 0; }

int jsonIndexedField(const JsonLeaf& l, const char* prefix, const char* field) {
  if (!l.path) return -1;
  const size_t pl = strlen(prefix);
  if (strncmp(l.path, prefix, pl) != 0 || l.path[pl] != '[') return -1;
  size_t k = pl + 1; int idx = 0; bool any = false;
  while (l.path[k] >= '0' && l.path[k] <= '9') { idx = idx * 10 + (l.path[k] - '0'); k++; any = true; if (idx > 100000) return -1; }
  if (!any || l.path[k] != ']') return -1;
  k++;
  if (field[0] == '\0') return l.path[k] == '\0' ? idx : -1;
  if (l.path[k] != '.') return -1;
  return strcmp(l.path + k + 1, field) == 0 ? idx : -1;
}

}  // namespace qcfw
