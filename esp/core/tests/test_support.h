// Test doubles. INSECURE: nothing in this file is cryptography; it must never be used outside tests.
#pragma once
#include "../qc_lora.h"
#include "../qc_store.h"
#include <map>
#include <vector>

// In-memory store with failure injection.
struct MemStore : qc::Store {
  std::map<int, std::vector<uint8_t>> m;
  int writes = 0;
  int failWriteAfter = -1;       // fail every write once `writes` reaches this count (-1 = never)
  bool failAllWrites = false, failAllReads = false;
  int failReadOf = -1, failWriteOf = -1;
  qc::StoreRead read(qc::StoreRecord id, uint8_t* buf, size_t cap, size_t* len) override {
    if (failAllReads || failReadOf == (int)id) return qc::StoreRead::ERROR;
    auto it = m.find((int)id);
    if (it == m.end()) return qc::StoreRead::NOT_FOUND;
    if (it->second.size() > cap) return qc::StoreRead::ERROR;
    memcpy(buf, it->second.data(), it->second.size()); *len = it->second.size();
    return qc::StoreRead::OK;
  }
  bool write(qc::StoreRecord id, const uint8_t* buf, size_t len) override {
    if (failAllWrites || failWriteOf == (int)id || (failWriteAfter >= 0 && writes >= failWriteAfter)) return false;
    m[(int)id].assign(buf, buf + len); writes++;
    return true;
  }
};

// INSECURE TEST DOUBLE, NOT AES-CCM. XOR keystream + keyed checksum tag; only checks plumbing:
// nonce uniqueness, AAD binding, tag verification.
struct InsecureTestAead : qc::Aead {
  uint8_t key = 0x5A;
  static uint64_t mix(uint64_t h, uint8_t b) { h ^= b; h *= 1099511628211ull; return h; }
  uint64_t stream(const uint8_t* n, size_t i) const {
    uint64_t h = 1469598103934665603ull ^ key;
    for (size_t k = 0; k < qc::kNonceLen; k++) h = mix(h, n[k]);
    h = mix(h, (uint8_t)i); h = mix(h, (uint8_t)(i >> 8));
    return h;
  }
  void tagOf(const uint8_t* n, const uint8_t* aad, size_t al, const uint8_t* ct, size_t cl, uint8_t t[8]) const {
    uint64_t h = 1469598103934665603ull ^ (key * 31u);
    for (size_t k = 0; k < qc::kNonceLen; k++) h = mix(h, n[k]);
    for (size_t k = 0; k < al; k++) h = mix(h, aad[k]);
    h = mix(h, 0xA5);
    for (size_t k = 0; k < cl; k++) h = mix(h, ct[k]);
    for (int k = 0; k < 8; k++) t[k] = (uint8_t)(h >> (8 * k));
  }
  bool seal(const uint8_t* n, const uint8_t* aad, size_t al, const uint8_t* pt, size_t pl, uint8_t* ct, uint8_t* tag) override {
    for (size_t i = 0; i < pl; i++) ct[i] = pt[i] ^ (uint8_t)stream(n, i);
    tagOf(n, aad, al, ct, pl, tag); return true;
  }
  bool open(const uint8_t* n, const uint8_t* aad, size_t al, const uint8_t* ct, size_t cl, const uint8_t* tag, uint8_t* pt) override {
    uint8_t t[8]; tagOf(n, aad, al, ct, cl, t);
    if (memcmp(t, tag, 8) != 0) return false;
    for (size_t i = 0; i < cl; i++) pt[i] = ct[i] ^ (uint8_t)stream(n, i);
    return true;
  }
};

// A well-formed blob with a rectangle (east/north metres around lat/lon) -- shared by link tests.
inline size_t makeBlob(uint32_t version, double lat, double lon, int n, uint8_t* out, size_t cap,
                       uint32_t validUntil = 2000000000u, uint8_t policy = qc::POLICY_SIGNALS_ENABLED) {
  qc::ConfigBlob b; b.version = version; b.vertexCount = (uint8_t)n; b.validUntil = validUntil; b.policyFlags = policy; b.boundaryMarginM = 3;
  for (int i = 0; i < n; i++) {
    const double a = 2 * 3.14159265358979 * i / n;
    const double r = (i % 2) ? 300.0 : 500.0;  // star-ish, no self intersection
    b.v[i].lat = (int32_t)((lat + r * __builtin_sin(a) / 111195.0) * 1e7);
    b.v[i].lon = (int32_t)((lon + r * __builtin_cos(a) / (111195.0 * __builtin_cos(lat * 3.14159265358979 / 180.0))) * 1e7);
  }
  return qc::buildConfigBlob(b, out, cap);
}

// geometry helpers around lat 51.17 / lon 71.45 (metres east/north of the centre)
inline int32_t tLat(double northM) { return (int32_t)__builtin_llround((51.17 + northM / 111194.9266) * 1e7); }
inline int32_t tLon(double eastM) { return (int32_t)__builtin_llround((71.45 + eastM / (111194.9266 * __builtin_cos(51.17 * 3.14159265358979 / 180))) * 1e7); }
