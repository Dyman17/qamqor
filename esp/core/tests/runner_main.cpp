#include "harness.h"
#ifdef _WIN32
#include <windows.h>
#endif
uint8_t* guardAlloc(size_t len, void** base) {
#ifdef _WIN32
  const size_t page = 4096;
  uint8_t* b = (uint8_t*)VirtualAlloc(nullptr, page * 2, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
  DWORD old; VirtualProtect(b + page, page, PAGE_NOACCESS, &old);
  *base = b; return b + page - (len > page ? page : len);
#else
  *base = malloc(len ? len : 1); return (uint8_t*)*base;
#endif
}
void guardFree(void* base) {
#ifdef _WIN32
  VirtualFree(base, 0, MEM_RELEASE);
#else
  free(base);
#endif
}
static TestCase g_tests[1024];
static int g_n = 0;
int g_checks = 0, g_failures = 0;
const char* g_current = "";
void testRegister(const char* name, void (*fn)()) { if (g_n < 1024) { g_tests[g_n].name = name; g_tests[g_n].fn = fn; g_n++; } }
TestCase* testRegistry(int* c) { *c = g_n; return g_tests; }
const char* vectorsDir() { const char* e = getenv("QC_VECTORS_DIR"); return e ? e : "build"; }
int main(int argc, char** argv) {
  const char* filter = argc > 1 ? argv[1] : nullptr;
  int ran = 0, failedTests = 0;
  for (int i = 0; i < g_n; i++) {
    if (filter && !strstr(g_tests[i].name, filter)) continue;
    g_current = g_tests[i].name;
    const int before = g_failures;
    g_tests[i].fn();
    ran++;
    if (g_failures != before) { failedTests++; printf("not ok  %s\n", g_tests[i].name); }
    else printf("ok      %s\n", g_tests[i].name);
  }
  printf("\n%d tests, %d failed; %d checks, %d failed checks\n", ran, failedTests, g_checks, g_failures);
  return g_failures ? 1 : 0;
}
