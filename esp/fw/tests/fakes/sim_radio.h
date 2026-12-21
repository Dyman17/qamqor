// Simulated SX1262 + air + virtual time for host tests of the MAC. TEST ONLY.
// Virtual time: SimWorld is both IClock and IWait; nothing sleeps. Airtime of every frame is qc::airtimeUs() (the core codec), so the sim
// stays tied to docs/architecture/lora-test-vectors.json. Loss and collision are seeded (deterministic for a seed).
#pragma once
#include <functional>
#include <vector>
#include "hal/clock.h"
#include "hal/radio.h"
#include "hal/random.h"
#include "hal/wait.h"

namespace simr {

struct SimWorld : qcfw::IClock, qcfw::IWait {
  uint64_t us_ = 1000000;   // start at 1 s so that "0" never looks like an unset timestamp
  uint32_t ms() override { return (uint32_t)(us_ / 1000); }
  uint64_t us() override { return us_; }
  void waitMs(uint32_t ms) override { us_ += (uint64_t)ms * 1000; waited += ms; }
  void advanceUs(uint64_t d) { us_ += d; }
  uint64_t waited = 0;
};

// Deterministic generator (xorshift64*), also the IRandom handed to the MAC.
struct SimRng : qcfw::IRandom {
  uint64_t s;
  explicit SimRng(uint64_t seed = 1) : s(seed ? seed : 0x9E3779B97F4A7C15ull) {}
  uint32_t next() { s ^= s >> 12; s ^= s << 25; s ^= s >> 27; return (uint32_t)((s * 0x2545F4914F6CDD1Dull) >> 32); }
  uint32_t range(uint32_t lo, uint32_t hi) override { lastLo = lo; lastHi = hi; return lo + next() % (hi - lo + 1); }
  uint32_t lastLo = 0, lastHi = 0;
};

struct TxRecord { std::vector<uint8_t> frame; uint64_t startUs, endUs; int8_t powerDbm; bool duringRx; };
struct RxWindowRecord { uint64_t openUs, preambleTimeoutUs; };
struct Downlink { uint64_t startUs; std::vector<uint8_t> frame; bool lost; bool collided; };

class SimRadio : public qcfw::IRadio {
 public:
  explicit SimRadio(SimWorld* w, uint64_t seed = 1) : w_(w), rng_(seed) {}

  // ---- knobs
  double lossProb = 0.0, collisionProb = 0.0;      // per scheduled downlink (decided at scheduling time from the seeded generator)
  uint32_t cadUs = 33000;                          // time a CAD takes [П: depends on SF, bench B7]
  uint32_t busyFailMs = 50;                        // a stuck BUSY pin costs this long before the driver reports the failure
  int stuckOps = 0;                                // ...only for operations in stuckMask (1 = CAD, 2 = TX, 4 = RX start, 8 = init; 0xF = all)
  int stuckMask = 0xF;                                // the next N operations fail (BUSY stuck); reset() does not clear them while > 0 and persistent
  bool persistentFail = false;                     // reset() never helps
  bool failResetOnly = false;                      // reset() itself fails
  bool silentRx = false;                           // pollRx never reports anything (a dead radio)
  void injectBusy(uint64_t fromUs, uint64_t toUs) { busy_.push_back({fromUs, toUs}); }
  int16_t rssiDbx10 = -1200;
  // A downlink that starts at startUs (preamble) and ends startUs + airtime. Loss / collision are drawn from the seeded generator.
  void scheduleDownlink(uint64_t startUs, const uint8_t* f, size_t n);
  std::function<void(const std::vector<uint8_t>&, uint64_t /*txEndUs*/)> onTx;   // a base model schedules its answer here

  // ---- log
  std::vector<TxRecord> tx; std::vector<RxWindowRecord> rxWindows;
  int inits = 0, resets = 0, cads = 0, sleeps = 0, txDuringRx = 0, txOverPower = 0, rejectedInits = 0, failedOps = 0;
  uint64_t lastTxEndUs = 0;

  // ---- IRadio
  bool avail = true;                               // false: a board without a transmitter (IRadio::available())
  bool available() override { return avail; }
  bool init(const qcfw::RadioConfig& cfg) override;
  qcfw::CadResult cad() override;
  bool transmit(const uint8_t* frame, size_t len, uint32_t timeoutMs) override;
  bool startRx(uint32_t preambleTimeoutMs) override;
  qcfw::RxEvent pollRx(uint8_t* buf, size_t cap, qcfw::RxInfo* info) override;
  int16_t instantRssiDbx10() override { return rssiDbx10; }
  bool reset() override;
  void sleep() override { sleeps++; rxOpen_ = false; }

 private:
  bool opFails(int bit);
  bool channelBusyAt(uint64_t t0, uint64_t t1) const;
  SimWorld* w_; SimRng rng_; qcfw::RadioConfig cfg_; bool inited_ = false;
  struct Span { uint64_t a, b; }; std::vector<Span> busy_; std::vector<Downlink> dl_;
  bool rxOpen_ = false, locked_ = false; uint64_t rxOpenUs_ = 0, rxTimeoutUs_ = 0; size_t lockIdx_ = 0; bool stuck_ = false;
};

}  // namespace simr
