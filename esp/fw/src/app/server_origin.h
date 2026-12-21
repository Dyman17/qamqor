// Binds the build flag -DQC_SERVER_ORIGIN="https://host" to a constant and checks it AT COMPILE TIME (plan 4.6).
// No flag, an empty flag or an invalid origin = the build fails. The base environment bench is selected with -DQC_ENV_BASE_BENCH.
#pragma once
#include "app/origin.h"

#ifndef QC_SERVER_ORIGIN
#error "QC_SERVER_ORIGIN is not defined: pass -DQC_SERVER_ORIGIN=\"https://api.example\" (an origin without a path). An empty origin does not build."
#endif

namespace qcfw {
constexpr const char* kServerOrigin = QC_SERVER_ORIGIN;
#ifdef QC_ENV_BASE_BENCH
constexpr bool kBenchEnv = true;
#else
constexpr bool kBenchEnv = false;
#endif
static_assert(validateOrigin(kServerOrigin, kBenchEnv) == OriginStatus::OK,
              "QC_SERVER_ORIGIN is not a valid origin: https://host[:port] only (http:// only in QC_ENV_BASE_BENCH to a private IPv4), no path, no query, no user info, not empty");
#ifdef QC_RELEASE
static_assert(!originIsPlaceholder(kServerOrigin), "base_release refuses to build with a placeholder (.invalid) server origin: set the real origin of the server");
#endif
}  // namespace qcfw
