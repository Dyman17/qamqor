// Pin conventions shared by all boards. Portable (no Arduino).
// Rule (plan 2.3): a pin without a confirmed source is kPinUnset (-1). Never put a guessed pin in as a fact.
#pragma once
#include <stdint.h>
namespace qcfw { namespace pins {
constexpr int8_t kPinUnset = -1;
constexpr bool isSet(int8_t p) { return p >= 0; }
}}  // namespace qcfw::pins
