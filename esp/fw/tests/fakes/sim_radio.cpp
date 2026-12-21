#include "fakes/sim_radio.h"
#include "qc_lora.h"
#include <string.h>

namespace simr {
using namespace qcfw;

void SimRadio::scheduleDownlink(uint64_t startUs, const uint8_t* f, size_t n) {
  Downlink d; d.startUs = startUs; d.frame.assign(f, f + n);
  d.lost = rng_.next() < (uint32_t)(lossProb * 4294967295.0);
  d.collided = rng_.next() < (uint32_t)(collisionProb * 4294967295.0);
  dl_.push_back(d);
}

bool SimRadio::channelBusyAt(uint64_t t0, uint64_t t1) const {
  for (const Span& s : busy_) if (s.a < t1 && s.b > t0) return true;
  for (const Downlink& d : dl_) { const uint64_t e = d.startUs + qc::airtimeUs(d.frame.size()); if (!d.lost && d.startUs < t1 && e > t0) return true; }
  return false;
}

// A stuck BUSY pin: the driver waits busyFailMs and reports failure. stuckOps counts down per failed operation (persistent: never).
bool SimRadio::opFails(int bit) {
  if ((stuck_ || stuckOps > 0) && (stuckMask & bit)) {
    if (stuckOps > 0 && !persistentFail) stuckOps--;
    stuck_ = true; failedOps++; w_->advanceUs((uint64_t)busyFailMs * 1000); return true;
  }
  return false;
}

bool SimRadio::init(const RadioConfig& cfg) {
  if (cfg.txPowerDbm > kTxPowerMaxDbm) { txOverPower++; rejectedInits++; return false; }   // a driver must never accept more
  if (opFails(8)) return false;
  cfg_ = cfg; inited_ = true; inits++; return true;
}

bool SimRadio::reset() {
  resets++; inited_ = false; rxOpen_ = false;
  if (failResetOnly) return false;
  if (!persistentFail) { stuck_ = false; stuckOps = 0; }
  return true;
}

CadResult SimRadio::cad() {
  if (!inited_ || opFails(1)) return CadResult::ERROR;
  cads++;
  const uint64_t t0 = w_->us(); w_->advanceUs(cadUs);
  return channelBusyAt(t0, w_->us()) ? CadResult::BUSY : CadResult::FREE;
}

bool SimRadio::transmit(const uint8_t* frame, size_t len, uint32_t timeoutMs) {
  if (!inited_ || opFails(2)) return false;
  const uint32_t air = qc::airtimeUs(len);
  if ((uint64_t)air > (uint64_t)timeoutMs * 1000) { failedOps++; w_->advanceUs((uint64_t)timeoutMs * 1000); return false; }
  TxRecord r; r.frame.assign(frame, frame + len); r.startUs = w_->us(); r.powerDbm = cfg_.txPowerDbm; r.duringRx = rxOpen_;
  if (rxOpen_) txDuringRx++;
  if (cfg_.txPowerDbm > kTxPowerMaxDbm) txOverPower++;
  rxOpen_ = false;
  w_->advanceUs(air);
  r.endUs = w_->us(); lastTxEndUs = r.endUs;
  tx.push_back(r);
  if (onTx) onTx(r.frame, r.endUs);
  return true;
}

bool SimRadio::startRx(uint32_t preambleTimeoutMs) {
  if (!inited_ || opFails(4)) return false;
  rxOpen_ = true; locked_ = false; rxOpenUs_ = w_->us(); rxTimeoutUs_ = (uint64_t)preambleTimeoutMs * 1000;
  rxWindows.push_back({rxOpenUs_, rxTimeoutUs_});
  return true;
}

RxEvent SimRadio::pollRx(uint8_t* buf, size_t cap, RxInfo* info) {
  if (!inited_) return RxEvent::ERROR;
  if (silentRx || !rxOpen_) return RxEvent::NONE;
  const uint64_t now = w_->us();
  if (!locked_) {
    // the earliest downlink whose PREAMBLE starts inside the window (a frame that began before the window opened is not heard)
    size_t best = (size_t)-1;
    for (size_t i = 0; i < dl_.size(); i++) {
      const Downlink& d = dl_[i];
      if (d.lost || d.startUs < rxOpenUs_ || d.startUs > rxOpenUs_ + rxTimeoutUs_) continue;
      if (best == (size_t)-1 || d.startUs < dl_[best].startUs) best = i;
    }
    if (best != (size_t)-1 && now >= dl_[best].startUs) { locked_ = true; lockIdx_ = best; }
    else if (now >= rxOpenUs_ + rxTimeoutUs_) { rxOpen_ = false; return RxEvent::PREAMBLE_TIMEOUT; }
    else return RxEvent::NONE;
  }
  const Downlink& d = dl_[lockIdx_];
  const uint64_t end = d.startUs + qc::airtimeUs(d.frame.size());
  if (now < end) return RxEvent::NONE;                 // a long frame keeps the window open past the preamble timeout
  rxOpen_ = false; locked_ = false;
  bool overlap = false;
  for (const Span& s : busy_) if (s.a < end && s.b > d.startUs) overlap = true;
  if (d.collided || overlap) return RxEvent::CRC_ERROR;
  if (d.frame.size() > cap) return RxEvent::ERROR;
  memcpy(buf, d.frame.data(), d.frame.size());
  info->len = d.frame.size(); info->rssiDbx10 = -900; info->snrDbx4 = 20;
  return RxEvent::FRAME;
}

}  // namespace simr
