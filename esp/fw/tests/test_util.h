// Small helpers for fw host tests. TEST ONLY.
#pragma once
#include "harness.h"
#include <string>
#include <vector>
#include <fstream>
#include <sstream>

inline std::vector<uint8_t> fromHex(const std::string& h) {
  std::vector<uint8_t> v;
  if (h == "-") return v;
  auto nib = [](char c) { return c >= 'a' ? c - 'a' + 10 : c >= 'A' ? c - 'A' + 10 : c - '0'; };
  for (size_t i = 0; i + 1 < h.size(); i += 2) v.push_back((uint8_t)((nib(h[i]) << 4) | nib(h[i + 1])));
  return v;
}
inline std::vector<std::vector<std::string>> readVectorLines(const char* file) {
  std::vector<std::vector<std::string>> out;
  std::ifstream f(std::string(vectorsDir()) + "/" + file);
  std::string line;
  while (std::getline(f, line)) {
    std::istringstream ss(line); std::vector<std::string> t; std::string w;
    while (ss >> w) t.push_back(w);
    if (!t.empty()) out.push_back(t);
  }
  return out;
}
