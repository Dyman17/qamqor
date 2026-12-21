// The earliest UTC second the base accepts as "the clock is real" (TLS needs a certificate validity check against a real date, plan 4.6).
// Source of truth: -DQC_BUILD_UTC=<unix seconds, real UTC> if the build system provides it (a pre-build script can pass it; the default build does not,
// to keep builds reproducible). Otherwise the compiler's __DATE__/__TIME__, which are in the LOCAL time of the build machine (up to UTC+14 / UTC-12),
// so one day is SUBTRACTED: the margin makes sure a machine east of Greenwich never produces a "build time" in the future of real UTC, which would
// make a correct NTP time look "older than the build" and keep the base offline.
#pragma once
#include "app/base_bridge.h"

namespace qcfw {
constexpr uint32_t kBuildClockMarginSec = 24u * 3600u;
#ifdef QC_BUILD_UTC
constexpr uint32_t kBuildUtcSec = (uint32_t)(QC_BUILD_UTC);
#else
constexpr uint32_t kBuildUtcSec = buildUtcFromMacros(__DATE__, __TIME__) > kBuildClockMarginSec ? buildUtcFromMacros(__DATE__, __TIME__) - kBuildClockMarginSec : 0u;
#endif
static_assert(kBuildUtcSec > 1700000000u, "build time looks wrong (before 2023-11): fix QC_BUILD_UTC or the build machine clock");
}  // namespace qcfw
