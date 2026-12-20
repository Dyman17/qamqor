// HAL: GNSS receiver (UC6580 on the collar): power switch and a raw NMEA byte stream. Portable.
#pragma once
#include <stddef.h>
#include <stdint.h>
namespace qcfw {
class IGnss {
 public:
  virtual ~IGnss() {}
  virtual void power(bool on) = 0;
  virtual bool powered() = 0;
  virtual size_t read(uint8_t* buf, size_t cap) = 0;   // raw NMEA bytes available now (0 = none)
  virtual void flush() = 0;
};
}  // namespace qcfw
