#include "cache.h"
#include <string.h>

namespace qcfw {

static void offer(qc::BaseCache& c, uint32_t version, bool clear, uint64_t offeredAtMs) {
  c.cfgVersion = version; c.clear = clear; c.offeredAtMs = offeredAtMs;
  // A cached blob of another version stays: the radio side cuts fragments only from a blob whose version equals the offer (qc_base), and the next
  // GET /device/geofence can then be a conditional request (If-None-Match), so the ETag / 304 path is reachable.
}

void cacheApplyHeartbeat(qc::BaseRadio& radio, const HeartbeatReply& r, const qc::BaseNow& now) {
  for (size_t s = 0; s < qc::kBaseMaxCollars; s++) if (qc::BaseCollar* c = radio.collar(s)) c->cache.command = qc::BaseCommand();
  for (size_t i = 0; i < r.nPending; i++) {
    const HbPending& p = r.pending[i];
    const int slot = radio.slotOfCode(p.code);
    if (slot < 0) continue;
    const uint64_t remainMs = p.expiresAtServerMs > r.serverTimeMs ? p.expiresAtServerMs - r.serverTimeMs : 0;
    qc::BaseCommand& cmd = radio.cache((size_t)slot).command;
    cmd.present = true; cmd.seq = p.cmdSeq; cmd.commandByte = p.commandByte; cmd.argument = p.argument;
    cmd.expiresAtSec = (uint32_t)((now.utcMs + remainMs) / 1000u);
  }
  for (size_t i = 0; i < r.nCfg; i++) {
    const int slot = radio.slotOfCode(r.cfg[i].code);
    if (slot >= 0) offer(radio.cache((size_t)slot), r.cfg[i].cfgVersion, r.cfg[i].clear, now.monoMs);
  }
}

void cacheApplyTelemetry(qc::BaseRadio& radio, size_t slot, const TelemetryReply& r) {
  if (!radio.collar(slot) || !r.hasCfg) return;
  qc::BaseCache& c = radio.cache(slot);
  c.cfgVersion = r.cfgVersion; c.clear = r.cleared;
}

void cacheApplyGeofence(qc::BaseRadio& radio, size_t slot, const GeofenceReply& r) {
  if (!radio.collar(slot)) return;
  qc::BaseCache& c = radio.cache(slot);
  if (!r.hasBlob || r.blobLen == 0 || r.blobLen > qc::kMaxBlob) { c.hasBlob = false; return; }
  memcpy(c.blob, r.blob, r.blobLen);
  c.blobLen = r.blobLen; c.blobVersion = r.configVersion; c.hasBlob = true;
}

size_t cacheApplyGatewayConfig(qc::BaseRadio& radio, const GatewayConfigReply& r, const qc::BaseNow& now) {
  (void)now;
  size_t n = 0;
  for (size_t i = 0; i < r.nDevices; i++) {
    const GatewayConfigReply::Dev& d = r.dev[i];
    if (!(d.hasFence || d.cleared) || d.cfgVersion == 0) continue;
    const int slot = radio.slotOfCode(d.code);
    if (slot < 0) continue;
    qc::BaseCache& c = radio.cache((size_t)slot);
    // After a base reboot every cache is empty and the version is the same as before: that is not a NEW offer. The version is recorded WITHOUT
    // offeredAt (no transfer timers restart); the collar's next telemetry shows whether it already runs it. Already known (same version): untouched.
    if (c.cfgVersion == d.cfgVersion && c.clear == d.cleared) continue;
    c.cfgVersion = d.cfgVersion; c.clear = d.cleared; n++;
  }
  return n;
}

}  // namespace qcfw
