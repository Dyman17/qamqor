// Time, stack and memory budgets of the collar firmware, proven at COMPILE time (review B2 and the "stack/heap budget" nit). Portable.
// A number here that is violated by a later edit stops the build: the longest stretch in which appTask can fail to feed the task watchdog
// is a sum of bounded parts, each bounded by a constant of the module that owns it.
#pragma once
#include "app/collar_app.h"
#include "app/radio_mac.h"
#include "qc_queue.h"
#include <stdint.h>
namespace qcfw {

// ---- Task watchdog (plan 2.6 L1): esp_task_wdt_init(kTaskWdtMs / 1000, true) is called in setup(); the Arduino default (5 s) is NOT relied on.
constexpr uint32_t kTaskWdtMs = 15000;
// appTask feeds the watchdog at the top of every loop, immediately before light sleep and immediately after it. Between two feeds there is exactly one of:
//   (a) one step(): at most one RadioMac window (kWindowWorstMs, bounded by its own constants, see radio_mac.h) plus the other blocking work
// ASSUMPTION, NOT ENFORCED IN CODE: the value below is an engineering estimate. Nothing measures or limits the other work of a step; bench B25 must measure the longest
// step and the task watchdog (the margin kWdtMarginMs covers it only if the estimate holds).
constexpr uint32_t kOtherStepWorkMs = 1500;   // battery ADC (16 reads + 2 ms), one NVS write (<= ~100 ms), GNSS UART drain, NMEA parsing; bench B25 measures
//   (b) one light sleep of at most kMaxSleepChunkMs (plan 2.5: sleep longer than 10 s is not enabled before B25 shows how the task watchdog counts it)
constexpr uint32_t kMaxSleepChunkMs = kCollarMaxWakeMs;   // step() never asks for a longer wait than this (nextWake caps at it)
constexpr uint32_t kWdtMarginMs = 3000;       // jitter, a slow flash page erase, a late tick
static_assert(kWindowWorstMs + kOtherStepWorkMs + kWdtMarginMs <= kTaskWdtMs, "a radio window plus the rest of a step plus a 3 s margin must stay under the task watchdog period");
static_assert(kMaxSleepChunkMs + kWdtMarginMs <= kTaskWdtMs, "a sleep chunk plus a 3 s margin must stay under the task watchdog period");
static_assert(kRx1DelayMs + kRxPreambleTimeoutMs + kRxMaxFrameMs + kRxGuardMs + kCadMaxMs + kTxTimeoutMaxMs + kRecoverMaxMs == kWindowWorstMs, "kWindowWorstMs is the sum of its parts");

// ---- guard task (plan 2.5): appTask must report within this; it reports from its loop AND from every bounded wait inside a window
constexpr uint32_t kGuardLivenessMs = 3000;
static_assert(kTxTimeoutMaxMs < kGuardLivenessMs, "the radio TX call has no heartbeat inside it, so it must be shorter than the guard liveness threshold");
static_assert(kCadMaxMs < kGuardLivenessMs, "the CAD call has no heartbeat inside it");
constexpr uint32_t kGuardPeriodMs = 20;

// ---- memory: every large object is static, nothing is allocated at run time
constexpr uint32_t kAppTaskStackBytes = 12288, kGuardTaskStackBytes = 3072;
static_assert(sizeof(CollarApp) <= 2048, "CollarApp is a static object: keep it small, the large buffers belong to the core");
static_assert(sizeof(qc::TelemetryQueue) <= 48u * 1024u, "the sample queue is 45 KiB of static RAM");
static_assert(sizeof(qc::CollarLink) + sizeof(qc::Governor) + sizeof(qc::TelemetryQueue) + sizeof(CollarApp) <= 128u * 1024u, "static RAM of the collar logic stays under 128 KiB of the 320 KiB");

}  // namespace qcfw
