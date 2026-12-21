// Collar-side MAC of one communication window (plan 3.4): admission (airtime budget), listen-before-talk, TX, RX1, fault handling.
// Portable, no Arduino, no delay(): time and waiting come through IClock / IWait, the back-off random number through IRandom.
// Status: host-tested on SimRadio only (tests/fakes/sim_radio.*). The SX1262 driver does not exist yet (RadioLib is not approved); every
// timing below is a [Д] default to be confirmed on the bench (B5-B9). Nothing here was ever on air.
//
// Contract with the application:
//  * The caller builds the uplink frame first (CollarLink::buildUplink with budget == nullptr: the budget is checked and charged HERE, once,
//    "by fact of transmission") and passes it in; the MAC never decides WHAT to send.
//  * The caller gives the MAC a gate (IRxGate) that forwards to CollarLink::setInRxWindow(): the link refuses to build/send while it is true.
//  * RADIO_FAIL is final for this boot: the application restarts (esp_restart) and the MAC refuses everything until then.
#pragma once
#include "hal/clock.h"
#include "hal/radio.h"
#include "hal/random.h"
#include "hal/wait.h"
#include "qc_lora.h"

namespace qcfw {

static_assert(kTxPowerMaxDbm <= 14, "the product ceiling is 14 dBm (protocol 867 MHz band, own base); do not raise it here");

constexpr uint8_t kProtoSf = 10, kProtoCr = 5, kProtoPreamble = 8; constexpr uint16_t kProtoBwKhz = 125;   // SF10 BW125 CR4/5, 8 preamble symbols (lora-protocol.md)
constexpr uint32_t kRx1DelayMs = 250;              // from the end of TX to the opening of the RX1 window
constexpr uint32_t kRxPreambleTimeoutMs = 2000;    // the base answers 250..1500 ms after the end of the uplink; preamble must start within this
constexpr uint32_t kRxMaxFrameMs = 2296;           // 255 B at SF10 BW125 CR4/5 (lora-test-vectors.json: 2295.808 ms)
constexpr uint32_t kRxGuardMs = 50;                // margin on top of the above before the MAC gives up on a radio that reports nothing
constexpr uint8_t kLbtMaxAttempts = 3;             // reliability 1.3.2
constexpr uint32_t kLbtPauseMinMs = 3000;
constexpr uint32_t kLbtPauseMaxMs = 7000;
constexpr uint32_t kMaxUplinkFrame = 64;           // [Д] the longest collar uplink is 43 B; keeps the window (TX + RX) under kTTxTotalMs
constexpr int16_t kLbtRssiOff = 0x7FFF;            // no RSSI threshold (default): CAD alone decides [ПРОВЕРИТЬ regulation]

enum class MacResult : uint8_t {
  OK,             // transmitted; *rxLen may be 0 (no downlink)
  BUDGET_DEFER,   // airtime budget refused: nothing was sent, the frame stays queued
  LBT_BUSY,       // channel busy after kLbtMaxAttempts: nothing was sent, the frame stays queued
  IN_RX,          // refused: a TX inside our own RX window is never allowed
  BAD_ARGUMENT,   // empty / longer than kMaxUplinkFrame / not initialised
  TX_FAILED,      // the transmit operation failed (BUSY stuck / TxDone timeout). The radio was reset and re-initialised, the airtime of the attempt is charged, and the
                  // frame is NOT sent again in this window (a timed-out TX may have radiated). The next window starts clean.
  RADIO_FAIL      // the radio did not recover after reset + re-init: latched, restart the system
};

// Forwards the RX window state to CollarLink::setInRxWindow().
class IRxGate {
 public:
  virtual ~IRxGate() {}
  virtual void setInRxWindow(bool in) = 0;
};

struct MacDeps {
  IRadio* radio = nullptr; IClock* clock = nullptr; IWait* wait = nullptr; IRandom* rng = nullptr; IRxGate* gate = nullptr;
  qc::AirtimeBudget* budget = nullptr;
};

struct MacWindow {                // timestamps are IClock::ms() values; zero until the step happened
  uint32_t startMs = 0, txStartMs = 0, txEndMs = 0, rxOpenMs = 0, endMs = 0;
  uint32_t txAirUs = 0; uint8_t lbtAttempts = 0; bool txDone = false;
  RxEvent rxEnd = RxEvent::NONE;  // how the RX1 window ended: FRAME, PREAMBLE_TIMEOUT, CRC_ERROR or ERROR; NONE = guard deadline
};

struct MacStats {
  uint32_t windows = 0, tx = 0, budgetDeferred = 0, lbtBusy = 0, lbtGaveUp = 0, rxFrames = 0, rxCrcErrors = 0, rxNothing = 0, rxGuardTimeouts = 0;
  uint32_t txBlockedInRx = 0, resets = 0, radioFail = 0, badArgument = 0, rssiBusy = 0, txFailed = 0;
};

class RadioMac {
 public:
  explicit RadioMac(const MacDeps& d) : d_(d) {}
  // Refuses (false, radio untouched) a configuration whose power exceeds kTxPowerMaxDbm, more than one channel is NOT refused (D2 uses [0]).
  bool init(const RadioConfig& cfg);
  // RSSI threshold (dBm x10) above which the channel counts as busy after a FREE CAD; kLbtRssiOff = disabled.
  void setLbtRssiBusy(int16_t dbmX10) { rssiBusy_ = dbmX10; }
  // One window: budget, LBT, TX, RX1. On OK a downlink (if any) is in rxBuf/*rxLen/*info; the caller feeds it to CollarLink::onFrame.
  MacResult runWindow(const uint8_t* frame, size_t len, uint8_t* rxBuf, size_t rxCap, size_t* rxLen, RxInfo* info, MacWindow* w);
  bool inRxWindow() const { return inRx_; }
  bool failed() const { return failed_; }
  const MacStats& stats() const { return st_; }
 private:
  bool recover();
  bool opCad(CadResult* r);
  bool opTx(const uint8_t* f, size_t n, uint32_t timeoutMs);
  bool opStartRx(uint32_t preambleMs);
  void setRx(bool in);
  MacDeps d_; RadioConfig cfg_; bool inited_ = false, failed_ = false, inRx_ = false; int16_t rssiBusy_ = kLbtRssiOff; MacStats st_;
};

}  // namespace qcfw
