// Replays the base-side transcripts of esp/emulator/test-vectors/golden-base.json through the REAL qc::BaseRadio and compares every answer
// (frame BYTES of downlinks, decisions, outcomes, events, counters). The expected answers were produced by this same C++ code, and the JS
// emulator is checked against them by esp/emulator/base-golden.test.mjs: both directions together pin JS and C++ to each other.
#include "harness.h"
#include "base_script.h"
#include <fstream>

TEST(base_golden_transcripts_replay_identically) {
  std::ifstream f(std::string(vectorsDir()) + "/golden-base.txt");
  CHECK(f.good());
  std::string line, scenario, op; int nOps = 0, nScen = 0, bad = 0;
  bscript::Script* s = nullptr;
  while (std::getline(f, line)) {
    if (!line.empty() && line.back() == '\r') line.pop_back();
    if (line.rfind("S ", 0) == 0) { delete s; s = new bscript::Script(); scenario = line.substr(2); nScen++; continue; }
    if (line.rfind("O ", 0) == 0) { op = line.substr(2); continue; }
    if (line.rfind("E ", 0) == 0) {
      std::string want = line.substr(2), got = s->run(op);
      for (char& c : got) if (c == '\n') c = '|';
      nOps++; g_checks++;
      if (got != want) { g_failures++; if (bad++ < 5) printf("  FAIL golden [%s] op %d: %.100s\n    want: %.160s\n    got : %.160s\n", scenario.c_str(), nOps, op.c_str(), want.c_str(), got.c_str()); }
    }
  }
  delete s;
  CHECK(nScen >= 15); CHECK(nOps >= 1500);
  printf("    golden-base: %d scenarios, %d ops\n", nScen, nOps);
}
