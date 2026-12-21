#include "app/radio_mac.h"

namespace qcfw {

bool RadioMac::init(const RadioConfig& cfg) {
  if (!d_.radio || !d_.clock || !d_.wait || !d_.rng || !d_.budget) return false;
  if (failed_) return false;   // RADIO_FAIL is latched until the system restarts: init() never clears it
  if (!d_.radio->available()) { unavailable_ = true; inited_ = false; return false; }   // intentional: not a fault, nothing counted
  if (cfg.txPowerDbm > kTxPowerMaxDbm || cfg.txPowerDbm < kTxPowerMinDbm || cfg.channelCount < 1 || cfg.channelCount > RadioConfig::kMaxChannels) return false;   // run-time half of the cap
  // the protocol's air parameters (docs/architecture/lora-protocol.md): the airtime budget, the RX windows and the 6 s limit are computed for exactly these
  if (cfg.spreadingFactor != kProtoSf || cfg.bandwidthKhz != kProtoBwKhz || cfg.codingRate != kProtoCr || cfg.preambleSymbols != kProtoPreamble || !cfg.crc || !cfg.explicitHeader) return false;
  cfg_ = cfg;
  inRx_ = false;
  inited_ = d_.radio->init(cfg_);
  if (!inited_) { failed_ = true; st_.radioFail++; }
  return inited_;
}

void RadioMac::setRx(bool in) {
  inRx_ = in;
  if (d_.gate) d_.gate->setInRxWindow(in);
}

// BUSY of the SX1262 that does not clear (the driver reports it as a failed operation after 50 ms): reset, re-init, then ONE retry by the
// caller. A second failure latches RADIO_FAIL.
bool RadioMac::recover() {
  st_.resets++;
  if (!d_.radio->reset() || !d_.radio->init(cfg_)) return false;
  return true;
}

bool RadioMac::opCad(CadResult* r) {
  *r = d_.radio->cad();
  if (*r != CadResult::ERROR) return true;
  if (!recover()) return false;
  *r = d_.radio->cad();
  return *r != CadResult::ERROR;
}
// One attempt only: a transmit that timed out may have radiated, so it is never repeated inside the window (the 6 s limit and the duty cycle count the
// first attempt). false = failed; the caller charges the airtime and calls recover().
bool RadioMac::opTx(const uint8_t* f, size_t n, uint32_t timeoutMs) { return d_.radio->transmit(f, n, timeoutMs); }
bool RadioMac::opStartRx(uint32_t preambleMs) {
  if (d_.radio->startRx(preambleMs)) return true;
  if (!recover()) return false;
  return d_.radio->startRx(preambleMs);
}

MacResult RadioMac::runWindow(const uint8_t* frame, size_t len, uint8_t* rxBuf, size_t rxCap, size_t* rxLen, RxInfo* info, MacWindow* w) {
  MacWindow dummy; if (!w) w = &dummy;
  *w = MacWindow();
  if (rxLen) *rxLen = 0;
  if (info) *info = RxInfo();
  w->startMs = d_.clock->ms();
  if (failed_) return MacResult::RADIO_FAIL;
  if (unavailable_) return MacResult::RADIO_UNAVAILABLE;
  if (inRx_) { st_.txBlockedInRx++; return MacResult::IN_RX; }          // never a TX inside our own RX window
  if (!inited_ || !frame || len == 0 || len > kMaxUplinkFrame || !rxBuf || !rxLen || !info) { st_.badArgument++; return MacResult::BAD_ARGUMENT; }
  st_.windows++;
  const uint32_t air = qc::airtimeUs(len);
  w->txAirUs = air;

  // 1. admission
  if (!d_.budget->canTransmit(d_.clock->ms(), air)) { st_.budgetDeferred++; w->endMs = d_.clock->ms(); return MacResult::BUDGET_DEFER; }

  // 2. listen before talk (reliability 1.3.2): ONE CAD per call. A busy channel returns LBT_BUSY with the random 3..7 s pause in retryAfterMs; the
  //    caller waits it out in its own scheduler and calls again (review B2: a 3..7 s blocking pause starved the 5 s task watchdog). Third busy CAD = give up.
  if (lbtPause_) {
    const uint32_t nowMs = d_.clock->ms();
    if ((int32_t)(nowMs - lbtNotBeforeMs_) < 0) { w->lbtAttempts = lbtTries_; w->retryAfterMs = lbtNotBeforeMs_ - nowMs; w->endMs = nowMs; return MacResult::LBT_BUSY; }
  }
  {
    w->lbtAttempts = (uint8_t)(lbtTries_ + 1);
    CadResult c;
    if (!opCad(&c)) { failed_ = true; st_.radioFail++; w->endMs = d_.clock->ms(); return MacResult::RADIO_FAIL; }
    bool busy = c == CadResult::BUSY;
    if (!busy && rssiBusy_ != kLbtRssiOff && d_.radio->instantRssiDbx10() > rssiBusy_) { busy = true; st_.rssiBusy++; }
    if (busy) {
      st_.lbtBusy++; lbtTries_++;
      w->endMs = d_.clock->ms();
      if (lbtTries_ >= kLbtMaxAttempts) { st_.lbtGaveUp++; lbtTries_ = 0; lbtPause_ = false; w->lbtGaveUp = true; return MacResult::LBT_BUSY; }
      w->retryAfterMs = d_.rng->range(kLbtPauseMinMs, kLbtPauseMaxMs);
      lbtPause_ = true; lbtNotBeforeMs_ = w->endMs + w->retryAfterMs;
      return MacResult::LBT_BUSY;
    }
    lbtTries_ = 0; lbtPause_ = false;
  }

  // 3. TX with a timeout of 2 x airtime; the budget is charged by fact of transmission
  w->txStartMs = d_.clock->ms();
  if (d_.observer) d_.observer->onTxStart(w->txStartMs);
  auto done = [&]() { if (d_.observer) d_.observer->onWindowEnd(d_.clock->ms()); };
  if (!opTx(frame, len, (2u * air + 999u) / 1000u)) {
    d_.budget->record(w->txStartMs, air);                // the first attempt is charged whether or not the chip says it finished
    st_.txFailed++;
    w->endMs = d_.clock->ms();
    done();
    if (!recover()) { failed_ = true; st_.radioFail++; return MacResult::RADIO_FAIL; }
    return MacResult::TX_FAILED;
  }
  w->txEndMs = d_.clock->ms(); w->txDone = true; st_.tx++;
  d_.budget->record(w->txStartMs, air);

  // 4. RX1: opens kRx1DelayMs after the end of TX; one downlink at most; the link refuses to TX meanwhile
  d_.wait->waitMs(kRx1DelayMs);
  setRx(true);
  w->rxOpenMs = d_.clock->ms();
  if (!opStartRx(kRxPreambleTimeoutMs)) { setRx(false); failed_ = true; st_.radioFail++; w->endMs = d_.clock->ms(); done(); return MacResult::RADIO_FAIL; }
  const uint32_t guardMs = kRxPreambleTimeoutMs + kRxMaxFrameMs + kRxGuardMs;   // a radio that never reports an end cannot keep the window open
  for (;;) {
    RxInfo ri; const RxEvent ev = d_.radio->pollRx(rxBuf, rxCap, &ri);
    if (ev == RxEvent::FRAME) { *rxLen = ri.len; *info = ri; st_.rxFrames++; w->rxEnd = ev; break; }
    if (ev == RxEvent::PREAMBLE_TIMEOUT) { st_.rxNothing++; w->rxEnd = ev; break; }
    if (ev == RxEvent::CRC_ERROR) { st_.rxCrcErrors++; w->rxEnd = ev; break; }
    if (ev == RxEvent::ERROR) {
      w->rxEnd = ev;
      if (!recover()) { setRx(false); failed_ = true; st_.radioFail++; w->endMs = d_.clock->ms(); done(); return MacResult::RADIO_FAIL; }
      break;   // the window is over (reset lost it); the uplink itself went out
    }
    if (qc::elapsedMs(d_.clock->ms(), w->rxOpenMs) >= guardMs) { st_.rxGuardTimeouts++; break; }
    d_.wait->waitMs(1);
  }
  setRx(false);
  d_.radio->sleep();
  w->endMs = d_.clock->ms();
  done();
  return MacResult::OK;
}

}  // namespace qcfw
