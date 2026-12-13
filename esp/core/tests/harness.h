// Tiny assert harness (no third-party code). Status: host tests only.
#pragma once
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

struct TestCase { const char* name; void (*fn)(); };
TestCase* testRegistry(int* count);
void testRegister(const char* name, void (*fn)());
extern int g_checks, g_failures;
extern const char* g_current;
const char* vectorsDir();  // QC_VECTORS_DIR env or "build"

struct Registrar { Registrar(const char* n, void (*f)()) { testRegister(n, f); } };
#define TEST(name) static void test_##name(); static Registrar reg_##name(#name, test_##name); static void test_##name()
#define CHECK(cond) do { g_checks++; if (!(cond)) { g_failures++; printf("  FAIL %s:%d [%s]: %s\n", __FILE__, __LINE__, g_current, #cond); } } while (0)
#define CHECK_EQ(a, b) do { g_checks++; long long _a = (long long)(a), _b = (long long)(b); if (_a != _b) { g_failures++; printf("  FAIL %s:%d [%s]: %s == %s (%lld vs %lld)\n", __FILE__, __LINE__, g_current, #a, #b, _a, _b); } } while (0)
#define CHECK_NEAR(a, b, tol) do { g_checks++; double _a = (double)(a), _b = (double)(b); if (!(_a - _b <= (tol) && _b - _a <= (tol))) { g_failures++; printf("  FAIL %s:%d [%s]: %s ~ %s (%g vs %g)\n", __FILE__, __LINE__, g_current, #a, #b, _a, _b); } } while (0)

// Deterministic xorshift PRNG for simulations / fuzz.
struct Rng {
  uint64_t s;
  explicit Rng(uint64_t seed) : s(seed ? seed : 88172645463325252ull) {}
  uint32_t next() { s ^= s << 13; s ^= s >> 7; s ^= s << 17; return (uint32_t)(s >> 16); }
  uint32_t below(uint32_t n) { return n ? next() % n : 0; }
  bool chance(uint32_t pct) { return below(100) < pct; }
};

// Buffer that ends exactly at an inaccessible guard page (Windows): any out-of-bounds read or write
// past `n` bytes crashes the test instead of passing silently. Elsewhere it is a plain allocation.
// (Implemented in runner_main.cpp so that <windows.h> macros never leak into the code under test.)
uint8_t* guardAlloc(size_t n, void** base);
void guardFree(void* base);
struct GuardBuf {
  uint8_t* p; size_t n; void* base;
  explicit GuardBuf(size_t len) : p(guardAlloc(len, &base)), n(len) {}
  ~GuardBuf() { guardFree(base); }
  GuardBuf(const GuardBuf&) = delete; GuardBuf& operator=(const GuardBuf&) = delete;
};
