#include "qc_governor.h"
#include "qc_crc32.h"

namespace qc {

namespace {
constexpr uint32_t kMagic = 0x564F4751u;  // 'QGOV'
constexpr size_t kHdr = 4 + 1 + 2 + 2;     // magic, ver, head, count
constexpr size_t kBlob = kHdr + kRecordRing * kSignalRecordBytes + 4;
}  // namespace

const SignalRecord& Governor::rec(size_t i) const { return ring_[(head_ + kRecordRing - 1 - i) % kRecordRing]; }

namespace {
const SignalRecord& ringAt(const SignalRecord* ring, size_t head, size_t i) { return ring[(head + kRecordRing - 1 - i) % kRecordRing]; }
}  // namespace

size_t Governor::serialize(uint8_t* b, size_t cap) const {
  if (cap < kBlob) return 0;
  putU32(b, kMagic); b[4] = 1; putU16(b + 5, (uint16_t)head_); putU16(b + 7, (uint16_t)count_);
  uint8_t* p = b + kHdr;
  for (size_t i = 0; i < kRecordRing; i++, p += kSignalRecordBytes) {
    const SignalRecord& r = ring_[i];
    putU32(p, r.utc); putU32(p + 4, r.mono); putU32(p + 8, r.boot);
    putU16(p + 12, r.soundMs); putU16(p + 14, r.vibMs); p[16] = r.flags;
  }
  putU32(p, crc32(b, kBlob - 4));
  return kBlob;
}

bool Governor::deserialize(const uint8_t* b, size_t len) {
  if (!b || len != kBlob) return false;
  if (getU32(b) != kMagic || b[4] != 1) return false;
  if (getU32(b + kBlob - 4) != crc32(b, kBlob - 4)) return false;
  const uint16_t h = getU16(b + 5), c = getU16(b + 7);
  if (h >= kRecordRing || c > kRecordRing) return false;
  SignalRecord tmp[kRecordRing];
  const uint8_t* p = b + kHdr;
  for (size_t i = 0; i < kRecordRing; i++, p += kSignalRecordBytes) {
    if (p[16] & 0xFEu) return false;
    tmp[i].utc = getU32(p); tmp[i].mono = getU32(p + 4); tmp[i].boot = getU32(p + 8);
    tmp[i].soundMs = getU16(p + 12); tmp[i].vibMs = getU16(p + 14); tmp[i].flags = p[16];
  }
  for (size_t i = 0; i < kRecordRing; i++) ring_[i] = tmp[i];
  head_ = h; count_ = c;
  return true;
}

bool Governor::init(Store* store, uint32_t bootId, uint32_t bootNowMs) {
  store_ = store; boot_ = bootId; bootStartMs_ = bootNowMs; quietDone_ = false;
  ep_ = Episode(); epRebuilt_ = false; greenActive_ = false; clearShadow();
  head_ = 0; count_ = 0; fault_ = true;
  if (!store) return false;
  uint8_t buf[kBlob + 8]; size_t n = 0;
  const StoreRead r = store->read(StoreRecord::GOVERNOR, buf, sizeof buf, &n);
  // NOT_FOUND is NOT "factory fresh": erased/lost flash must not reset the daily caps. Fault stays latched
  // until the authorised clearFaultAndResetCounters() provisions the record.
  if (r != StoreRead::OK || !deserialize(buf, n)) { head_ = 0; count_ = 0; return false; }  // fault stays latched
  fault_ = false;
  return true;
}

void Governor::clearShadow() {
  shEp_ = Episode(); shHead_ = 0; shCount_ = 0;
  for (size_t i = 0; i < kRecordRing; i++) shRing_[i] = SignalRecord();
}

void Governor::clearFaultAndResetCounters() {
  head_ = 0; count_ = 0; fault_ = false; ep_ = Episode(); epRebuilt_ = false; clearShadow();
  for (size_t i = 0; i < kRecordRing; i++) ring_[i] = SignalRecord();
  if (!persist()) fault_ = true;
}

void Governor::configure(const GovernorConfig& c) {
  cfg_.cooldownSec = c.cooldownSec < kCooldownMinSec ? kCooldownMinSec : c.cooldownSec;
  cfg_.dailyCapSound = c.dailyCapSound > kDayCapSound ? kDayCapSound : c.dailyCapSound;
  cfg_.dailyCapVibe = c.dailyCapVibe > kDayCapVibe ? kDayCapVibe : c.dailyCapVibe;
  cfg_.vibMs = c.vibMs > kVibMaxMs ? kVibMaxMs : c.vibMs;
  // Switching live <-> shadow: the shadow ring/episode are dropped (stale simulation), the real ring and real
  // episode are untouched. Live therefore keeps enforcing its own history exactly (shadow can neither loosen
  // nor tighten it); a fresh shadow period starts with an empty simulation.
  if (configured_ && cfg_.signalsEnabled != c.signalsEnabled) clearShadow();
  cfg_.signalsEnabled = c.signalsEnabled;
  cfg_.manualMode = c.manualMode;
  configured_ = true;
}

bool Governor::persist() {
  if (!store_) return false;
  uint8_t buf[kBlob];
  const size_t n = serialize(buf, sizeof buf);
  return n != 0 && store_->write(StoreRecord::GOVERNOR, buf, n);
}

// Age of a record in ms. Conservative: when the clocks disagree or are unknown the SMALLER age wins
// (record counts as fresher); a record from an earlier boot without usable UTC is at least as old
// as this boot's uptime, and no older is assumed.
uint32_t Governor::ageMs(const SignalRecord& r, const GovInputs& in) const {
  bool have = false; uint32_t age = 0xFFFFFFFFu;
  if (r.boot == boot_) { age = elapsedMs(in.nowMs, r.mono); have = true; }
  if (in.timeValid && (r.flags & 1u)) {
    uint32_t a;
    if (in.utcSec < r.utc) a = 0;
    else { const uint32_t ds = in.utcSec - r.utc; a = ds > 4294967u ? 0xFFFFFFFFu : ds * 1000u; }
    if (!have || a < age) age = a;
    have = true;
  }
  if (!have) age = elapsedMs(in.nowMs, bootStartMs_);   // lower bound of the true age
  return age;
}

uint16_t Governor::countSound(const GovInputs& in, uint32_t windowMs) const {
  uint16_t n = 0;
  for (size_t i = 0; i < count_; i++) if (rec(i).soundMs && ageMs(rec(i), in) < windowMs) n++;
  return n;
}

void Governor::observe(uint32_t nowMs, bool fixOk, Zone confirmed) {
  if (fixOk && confirmed == Zone::GREEN) {
    if (!greenActive_) { greenActive_ = true; greenSinceMs_ = nowMs; }
    if (elapsedMs(nowMs, greenSinceMs_) >= kEpisodeGreenResetMs) {
      auto relax = [nowMs](Episode& e) {
        if (!e.exhausted || elapsedMs(nowMs, e.pauseStartMs) >= kEpisodePauseMs) { e.count = 0; e.exhausted = false; }
      };
      relax(ep_); relax(shEp_);
    }
  } else {
    greenActive_ = false;   // non-GREEN, unknown or rejected fix breaks the GREEN run
  }
}

// Conservative episode rebuild after a reboot (the episode state is RAM-only), on the first decide() with
// valid time. The newest persisted signal records (up to 3) are counted toward the series; 3 => exhausted,
// pause counted from the newest one (conservative ageMs(), wrap-safe). Records younger than the pause always
// count (the required rule). OLDER records count too: the GREEN-reset requirement is not persisted, so after
// a reboot we cannot prove that the animal was ever GREEN, and a reboot must never give more signals than no
// reboot. Cost: after any reboot the series is released only by GREEN >= 60 s seen SINCE BOOT (and 10 min
// since the newest signal). Not unrecoverable: observe() relaxes the state through exactly that path.
void Governor::rebuildEpisode(const GovInputs& in) {
  epRebuilt_ = true;
  uint8_t n = 0; bool haveNewest = false; uint32_t newestAge = 0;
  for (size_t i = 0; i < count_; i++) {
    const SignalRecord& r = rec(i);
    if (!r.soundMs && !r.vibMs) continue;
    const uint32_t a = ageMs(r, in);
    if (!haveNewest || a < newestAge) { haveNewest = true; newestAge = a; }
    if (n < kEpisodeMax) n++;
  }
  ep_.count = n;
  ep_.exhausted = n >= kEpisodeMax;
  ep_.pauseStartMs = haveNewest ? in.nowMs - newestAge : in.nowMs;
}

GovDecision Governor::decide(const GovInputs& in, const SignalRequest& req) {
  GovDecision d;
  auto denyAll = [&](Deny r) { d.soundReason = r; d.vibReason = r; return d; };
  observe(in.nowMs, in.fixPassedFilters, in.zone);
  if (!quietDone_ && elapsedMs(in.nowMs, bootStartMs_) >= kQuietMs) quietDone_ = true;
  if (!configured_) return denyAll(Deny::NOT_CONFIGURED);
  if (fault_) return denyAll(Deny::COUNTER_FAULT);
  if (in.signalsInhibited) return denyAll(Deny::LINK_INHIBITED);
  if (in.state != SysState::EVAL && in.state != SysState::TRACK) return denyAll(Deny::STATE);
  if (!in.fixPassedFilters) return denyAll(Deny::FIX);
  if (!in.timeValid) return denyAll(Deny::TIME);
  if (!epRebuilt_) rebuildEpisode(in);
  if (!in.fenceOk) return denyAll(Deny::NO_FENCE);
  if (in.manualMode || cfg_.manualMode) return denyAll(Deny::MANUAL);
  if (in.battery != BatteryLevel::OK) return denyAll(Deny::BATTERY);
  if (!in.tempOk) return denyAll(Deny::TEMP);
  if (in.radioTx) return denyAll(Deny::RADIO_TX);
  if (in.safeFlag) return denyAll(Deny::SAFE);
  // ESCAPE of the confirmed zone OR of this very fix: an escaping animal never gets a signal (defence in depth
  // behind ZoneFilter, which already clears signalEligible for a raw-ESCAPE fix).
  if (in.zone == Zone::ESCAPE || in.rawZone == Zone::ESCAPE) return denyAll(Deny::ZONE_ESCAPE);
  if (in.zone != Zone::YELLOW && in.zone != Zone::ORANGE && in.zone != Zone::RED) return denyAll(Deny::ZONE_NO_SIGNAL);
  if (in.confirmations < 3) return denyAll(Deny::CONFIRMATIONS);
  // Second, independent gate: the filter verdict. `confirmations` alone is not enough (E,E,Y used to reach 3).
  if (!in.signalEligible) return denyAll(Deny::NOT_ELIGIBLE);
  if (!quietDone_) return denyAll(Deny::QUIET);
  const bool shadowMode = !cfg_.signalsEnabled;
  Episode& ep = shadowMode ? shEp_ : ep_;
  const SignalRecord* ring = shadowMode ? shRing_ : ring_;
  const size_t head = shadowMode ? shHead_ : head_, count = shadowMode ? shCount_ : count_;
  if (ep.exhausted || ep.count >= kEpisodeMax) return denyAll(Deny::EPISODE);

  uint16_t sMs = req.sound ? (req.soundMs > kSoundMaxMs ? kSoundMaxMs : req.soundMs) : 0;
  uint16_t vMs = req.vib ? (req.vibMs > cfg_.vibMs ? cfg_.vibMs : req.vibMs) : 0;
  if (sMs == 0 && vMs == 0) return denyAll(Deny::NOTHING_REQUESTED);

  // Hourly cap counts signal events (a sound+vibration package is one event).
  uint16_t hour = 0, cs = 0, cv = 0; uint32_t w30s = 0, w30v = 0;
  bool cdS = false, cdV = false;
  const uint32_t cdMs = (uint32_t)cfg_.cooldownSec * 1000u;
  for (size_t i = 0; i < count; i++) {
    const SignalRecord& r = ringAt(ring, head, i);
    const uint32_t a = ageMs(r, in);
    if (a < kHourMs) hour++;
    if (a < kDayMs) { if (r.soundMs) cs++; if (r.vibMs) cv++; }
    if (a < kWindow30Ms) { w30s += r.soundMs; w30v += r.vibMs; }
    if (a < cdMs) { if (r.soundMs) cdS = true; if (r.vibMs) cdV = true; }
  }
  Deny sr = Deny::NONE, vr = Deny::NONE;
  if (sMs) {
    if (cdS) sr = Deny::COOLDOWN;
    else if (cs >= cfg_.dailyCapSound) sr = Deny::DAY_CAP;
    else if (w30s + sMs > kWindow30MaxMs) sr = Deny::WINDOW30;
  }
  if (vMs) {
    if (cdV) vr = Deny::COOLDOWN;
    else if (cv >= cfg_.dailyCapVibe) vr = Deny::DAY_CAP;
    else if (w30v + vMs > kWindow30MaxMs) vr = Deny::WINDOW30;
  }
  if (hour >= kHourCap) { if (sMs) sr = Deny::HOUR_CAP; if (vMs) vr = Deny::HOUR_CAP; }
  const bool okS = sMs && sr == Deny::NONE, okV = vMs && vr == Deny::NONE;
  d.soundReason = sMs ? sr : Deny::NOTHING_REQUESTED;
  d.vibReason = vMs ? vr : Deny::NOTHING_REQUESTED;
  if (!okS && !okV) return d;

  if (shadowMode) {   // shadow: same limits on the RAM-only shadow ring; nothing fires, nothing persisted
    d.shadow = true; d.wouldSignal = true;
    if (okS) d.soundReason = Deny::SHADOW;
    if (okV) d.vibReason = Deny::SHADOW;
    d.log.sound = okS; d.log.vib = okV;
    d.log.dailyIndexSound = (uint16_t)(cs + (okS ? 1 : 0));
    d.log.dailyIndexVib = (uint16_t)(cv + (okV ? 1 : 0));
    SignalRecord nr;
    nr.utc = in.utcSec; nr.mono = in.nowMs; nr.boot = boot_; nr.flags = 1;
    nr.soundMs = okS ? sMs : 0; nr.vibMs = okV ? vMs : 0;
    shRing_[shHead_] = nr; shHead_ = (shHead_ + 1) % kRecordRing; if (shCount_ < kRecordRing) shCount_++;
    if (++shEp_.count >= kEpisodeMax) { shEp_.exhausted = true; shEp_.pauseStartMs = in.nowMs; }
  } else {
    // persist BEFORE the actuator may fire; a failed write denies and latches the fault
    SignalRecord nr;
    nr.utc = in.utcSec; nr.mono = in.nowMs; nr.boot = boot_; nr.flags = in.timeValid ? 1 : 0;
    nr.soundMs = okS ? sMs : 0; nr.vibMs = okV ? vMs : 0;
    const size_t oldHead = head_, oldCount = count_;
    const SignalRecord old = ring_[head_];
    ring_[head_] = nr; head_ = (head_ + 1) % kRecordRing; if (count_ < kRecordRing) count_++;
    if (!persist()) {
      ring_[oldHead] = old; head_ = oldHead; count_ = oldCount; fault_ = true;
      d.soundReason = Deny::PERSIST_FAIL; d.vibReason = Deny::PERSIST_FAIL;
      return d;
    }
    d.sound = okS; d.vib = okV; d.soundMs = nr.soundMs; d.vibMs = nr.vibMs;
    d.soundReason = okS ? Deny::NONE : d.soundReason;
    d.vibReason = okV ? Deny::NONE : d.vibReason;
    d.log.sound = okS; d.log.vib = okV;
    d.log.dailyIndexSound = (uint16_t)(cs + (okS ? 1 : 0));
    d.log.dailyIndexVib = (uint16_t)(cv + (okV ? 1 : 0));
    if (++ep_.count >= kEpisodeMax) { ep_.exhausted = true; ep_.pauseStartMs = in.nowMs; }
  }
  d.log.utcSec = in.utcSec; d.log.timeValid = in.timeValid; d.log.zone = in.zone;
  d.log.distM = in.distM; d.log.hdop = in.hdop; d.log.sats = in.sats;
  return d;
}

}  // namespace qc
