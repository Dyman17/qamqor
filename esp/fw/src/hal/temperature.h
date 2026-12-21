// HAL: chip temperature (ESP32-S3 internal sensor). Portable. This is the temperature of the SILICON (self-heating included), never the
// cell temperature: it may only INHIBIT signals, it is never reported or named as battery protection (decision D10).
#pragma once
namespace qcfw {
class ITemperature {
 public:
  virtual ~ITemperature() {}
  virtual float celsius() = 0;   // NaN = no reading
};
}  // namespace qcfw
