// Base-side transcript driver: links the REAL esp/core qc_base and answers one op per stdin line (language: esp/core/tests/base_script.h).
// Built by gen-golden.mjs into a temp directory; nothing here is part of esp/core. Multi-line answers use '|' instead of newlines.
#include <iostream>
#include "../../core/tests/base_script.h"

int main() {
  bscript::Script s; std::string line;
  while (std::getline(std::cin, line)) {
    if (!line.empty() && line.back() == '\r') line.pop_back();
    std::string r = s.run(line);
    for (char& c : r) if (c == '\n') c = '|';
    std::cout << r << "\n";
  }
  return 0;
}
