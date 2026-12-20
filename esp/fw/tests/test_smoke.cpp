// P0: the harness itself (compiles, registers, runs, counts).
#include "test_util.h"
TEST(fw_harness_runs_and_counts) {
  const int before = g_checks - 0;
  CHECK(true); CHECK_EQ(2 + 2, 4); CHECK_NEAR(1.0, 1.0000001, 1e-3);
  const int made = g_checks - before; CHECK_EQ(made, 3);
}
TEST(fw_guard_buffer_available) { GuardBuf b(16); b.p[0] = 1; b.p[15] = 2; CHECK_EQ(b.p[0] + b.p[15], 3); }
