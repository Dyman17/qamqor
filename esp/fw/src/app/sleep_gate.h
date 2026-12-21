// May the MCU enter light sleep now? Portable. Every field DEFAULTS TO "busy": a caller that forgets a field never sleeps.
// Rules (plan 2.5): no sleep while an actuator is active, TX or RX is running, a flash write is pending, the guard task has NOT confirmed its pause
// (plan 2.5: sleep needs guardPauseConfirmed == true, the guard acknowledged and stopped checking liveness), provisioning is active, within kRadioTailMs after the last TX/RX end
// (TX, sound and motor are never together and keep >= 200 ms apart), or when the next event is closer than kMinSleepMs.
#pragma once
#include <stdint.h>
namespace qcfw {
constexpr uint32_t kRadioTailMs = 200;
constexpr uint32_t kMinSleepMs = 50;       // [Д] the single threshold (plan 2.5 uses the same 50 ms) below this the wake-up cost outweighs the sleep
struct SleepInputs {
  bool actuatorActive = true;
  bool txActive = true;
  bool rxActive = true;
  bool gnssReceiving = true;          // the GNSS UART is receiving (a session): light sleep would lose NMEA bytes; default = busy
  bool flashWritePending = true;
  bool guardPauseConfirmed = false;   // true only after guardTask acknowledged the pause request; default = not confirmed = no sleep
  bool provisioning = true;
  uint32_t msSinceRadioEnd = 0;       // wrap-safe elapsed time since the last TX/RX ended; pass 0xFFFFFFFF when there was none
  uint32_t msToNextEvent = 0;         // time to the next scheduled wake-up (GNSS cycle, window, supervisor)
};
enum class SleepBlock : uint8_t { NONE = 0, ACTUATOR, TX, RX, GNSS_RX, FLASH_WRITE, GUARD_NOT_PAUSED, PROVISIONING, RADIO_TAIL, EVENT_SOON };
struct SleepGate {
  static SleepBlock blocker(const SleepInputs& in) {
    if (in.actuatorActive) return SleepBlock::ACTUATOR;
    if (in.txActive) return SleepBlock::TX;
    if (in.rxActive) return SleepBlock::RX;
    if (in.gnssReceiving) return SleepBlock::GNSS_RX;
    if (in.flashWritePending) return SleepBlock::FLASH_WRITE;
    if (!in.guardPauseConfirmed) return SleepBlock::GUARD_NOT_PAUSED;
    if (in.provisioning) return SleepBlock::PROVISIONING;
    if (in.msSinceRadioEnd < kRadioTailMs) return SleepBlock::RADIO_TAIL;
    if (in.msToNextEvent < kMinSleepMs) return SleepBlock::EVENT_SOON;
    return SleepBlock::NONE;
  }
  static bool maySleep(const SleepInputs& in) { return blocker(in) == SleepBlock::NONE; }
};
}  // namespace qcfw
