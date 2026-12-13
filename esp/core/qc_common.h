// Qamqor collar core: shared tiny helpers. No heap, no exceptions, no Arduino.
// Status: host-tested only; not tested on hardware.
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace qc {

inline void putU16(uint8_t* p, uint16_t v) { p[0] = (uint8_t)(v & 0xFF); p[1] = (uint8_t)(v >> 8); }
inline void putU32(uint8_t* p, uint32_t v) {
  p[0] = (uint8_t)(v & 0xFF); p[1] = (uint8_t)((v >> 8) & 0xFF);
  p[2] = (uint8_t)((v >> 16) & 0xFF); p[3] = (uint8_t)(v >> 24);
}
inline uint16_t getU16(const uint8_t* p) { return (uint16_t)(p[0] | ((uint16_t)p[1] << 8)); }
inline uint32_t getU32(const uint8_t* p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
inline void putI32(uint8_t* p, int32_t v) { putU32(p, (uint32_t)v); }
inline int32_t getI32(const uint8_t* p) { return (int32_t)getU32(p); }

// Wrap-safe elapsed milliseconds between two uint32 millis() readings (valid for spans < 2^31 ms).
inline uint32_t elapsedMs(uint32_t now, uint32_t then) { return now - then; }

}  // namespace qc
