// Server answers -> BaseRadio caches (plan 4.4). Pure functions: data in, data out. Port of Base.heartbeat()/forward() cache updates.
#pragma once
#include "base_bridge.h"

namespace qcfw {

// Heartbeat answer: every collar's command is cleared first (what the server no longer lists is no longer pending), then `pending` is applied.
// The server's expiry is converted through the SERVER's own clock: remaining = expiresAt - serverTime, expiresAtSec = (now.utcMs + remaining) / 1000.
// `cfgChanged` sets cfgVersion/clear and offeredAtMs = now.monoMs (a new offer restarts the transfer timers). Unknown codes are ignored.
void cacheApplyHeartbeat(qc::BaseRadio& radio, const HeartbeatReply& r, const qc::BaseNow& now);
// Telemetry answer: cfg {version, cleared} only. No offeredAt (as in the JS emulator). A non-history answer only.
void cacheApplyTelemetry(qc::BaseRadio& radio, size_t slot, const TelemetryReply& r);
// Geofence answer: the blob that the radio side cuts into fragments. hasBlob == false (no fence on the server) drops the cached blob.
void cacheApplyGeofence(qc::BaseRadio& radio, size_t slot, const GeofenceReply& r);
// Startup sync from GET /gateway/config: records the server's version/clear per collar WITHOUT a new offer time (a reboot of the base is not a new
// config offer). Only cfgChanged in a heartbeat is an offer. Returns the number of collars whose recorded version changed.
size_t cacheApplyGatewayConfig(qc::BaseRadio& radio, const GatewayConfigReply& r, const qc::BaseNow& now);

}  // namespace qcfw
