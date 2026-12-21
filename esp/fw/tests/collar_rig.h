// Shared rig of the collar application tests: virtual time, a fake GNSS that emits real NMEA, the PIN-LEVEL actuator model, a real CollarLink / Governor
// / queue on a fake NVS. TEST ONLY. Included by test_collar_app.cpp and test_collar_scenarios.cpp.
#pragma once
#include "test_util.h"
#include "test_support.h"
#include "fakes/sim_radio.h"
#include "fakes/fake_nvs_backend.h"
#include "app/nvs_store.h"
#include "app/collar_app.h"
#include "qc_crc32.h"
#include <stddef.h>
#include <functional>
#include <string>
#include <vector>
using namespace qcfw;
using namespace simr;

namespace {
const uint32_t kCollar = 0xC011A5u, kBase = 0xBA5E01u;

std::string withSum(const std::string& body) { uint8_t x = 0; for (char c : body) x ^= (uint8_t)c; char t[8]; snprintf(t, sizeof t, "*%02X\r\n", x); return "$" + body + t; }

struct FakeGnss : IGnss {
  SimWorld* w = nullptr; bool on = false, mute = false; uint32_t nextMs = 0, ttffMs = 20000, t0Ms = 0; double east = 0, north = 0;
  std::string buf; std::vector<uint32_t> emitAt; int powerOns = 0, powerOffs = 0; std::vector<uint32_t> onAt; std::vector<std::string>* ev = nullptr;
  uint64_t simDayOffset = 0; uint64_t* clockDays = nullptr;   // extra whole days added to the GNSS clock (long runs where the 32-bit ms counter wraps)
  bool noPower = false;   // pins unset / power switch missing: power(true) changes nothing
  void power(bool p) override {
    if (noPower) return;
    if (p == on) return;
    on = p; buf.clear();
    if (p) { powerOns++; onAt.push_back(w->ms()); nextMs = w->ms() + ttffMs; if (ev) ev->push_back("gnss_on"); } else { powerOffs++; if (ev) ev->push_back("gnss_off"); }
  }
  bool powered() override { return on; }
  static std::string fmt(double deg, bool lon) { const int d = (int)deg; char b[32]; snprintf(b, sizeof b, lon ? "%03d%08.5f" : "%02d%08.5f", d, (deg - d) * 60.0); return b; }
  uint64_t elapsed64_ = 0; uint32_t lastEmitAt_ = 0; bool haveEmit_ = false;   // unwrapped time since t0Ms: the 32-bit ms counter wraps at 49.7 days
  void emit(uint32_t atMs) {
    if (!haveEmit_) { haveEmit_ = true; lastEmitAt_ = t0Ms; } elapsed64_ += (uint32_t)(atMs - lastEmitAt_); lastEmitAt_ = atMs;
    const uint64_t tot = 6ull * 3600ull + elapsed64_ / 1000ull + simDayOffset * 86400ull;   // seconds since 2026-12-21 00:00 UTC; the date advances with the days (a fixed date made UTC run backwards every 24 h)
    const uint32_t s = (uint32_t)(tot % 86400ull); const long dd = (long)(tot / 86400ull);
    long z = 20808L + dd + 719468L;   // days from 1970-01-01 to 2026-12-21 is 20443
    const long era = (z >= 0 ? z : z - 146096) / 146097; const unsigned doe = (unsigned)(z - era * 146097); const unsigned yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    const long y0 = (long)yoe + era * 400; const unsigned doy = doe - (365 * yoe + yoe / 4 - yoe / 100); const unsigned mp = (5 * doy + 2) / 153;
    const unsigned dday = doy - (153 * mp + 2) / 5 + 1, mon = mp < 10 ? mp + 3 : mp - 9; const long yr = y0 + (mon <= 2 ? 1 : 0);
    char dt[24]; snprintf(dt, sizeof dt, "%02u%02u%02u", dday % 100u, mon % 100u, (unsigned)(yr % 100));
    char tm[16]; snprintf(tm, sizeof tm, "%02u%02u%02u.00", (s / 3600) % 24, (s / 60) % 60, s % 60);
    const double lat = 51.17 + north / 111195.0, lon = 71.45 + east / (111195.0 * __builtin_cos(lat * 3.14159265358979 / 180.0));
    buf += withSum(std::string("GNGGA,") + tm + "," + fmt(lat, false) + ",N," + fmt(lon, true) + ",E,1,09,1.20,100.0,M,0.0,M,,");
    buf += withSum(std::string("GNRMC,") + tm + ",A," + fmt(lat, false) + ",N," + fmt(lon, true) + ",E,1.00,90.0," + dt + ",,,A");
  }
  size_t read(uint8_t* b, size_t cap) override {
    while (on && (int32_t)(w->ms() - nextMs) >= 0) { if (!mute) { emit(nextMs); emitAt.push_back(nextMs); } nextMs += 1000; }
    const size_t n = buf.size() < cap ? buf.size() : cap; memcpy(b, buf.data(), n); buf.erase(0, n); return n;
  }
  void flush() override { buf.clear(); }
  // the diamond fence of makeBlob(n = 4): inside, d(x) along the east axis = 257.2 - 0.5145 x
  void setD(double d) { east = (257.2 - d) / 0.5145; north = 0; }
};
struct FakeBattery : IBattery { uint16_t mv = 3900; int reads = 0; std::vector<std::string>* ev = nullptr; std::vector<uint32_t> at; SimWorld* w = nullptr;
  uint16_t millivolts() override { reads++; if (ev) ev->push_back("batt"); if (w) at.push_back(w->ms()); return mv; } bool chargerPresent() override { return false; } };
struct FakeTemp : ITemperature { float c = 25.0f; float celsius() override { return c; } };
struct FakeTimer : IOneShotTimer { bool armed = false, lost = false; uint32_t atMs = 0, ms = 0; SimWorld* w = nullptr;
  bool failArm = false; bool arm(uint32_t m) override { if (failArm) return false; armed = true; ms = m; atMs = w->ms() + m; return true; } void cancel() override { armed = false; } };
struct FakeAct : IActuators {
  SimWorld* w = nullptr; bool on = false, okStart = true, autoOff = true, soundFails = false; ActuatorKind kind = ActuatorKind::SOUND; uint32_t startMs = 0; uint16_t dur = 0;
  struct Rec { ActuatorKind kind; uint32_t startMs, stopMs, requested; }; std::vector<Rec> log; int starts = 0; uint32_t maxSound = 0, maxVib = 0;
  std::function<void()> onStart; std::vector<std::string>* ev = nullptr; bool bothOn = false;
  bool start(ActuatorKind k, uint16_t d, uint16_t) override {
    if (!okStart || (soundFails && k == ActuatorKind::SOUND)) return false;
    if (on) bothOn = true;
    on = true; kind = k; startMs = w->ms(); dur = d; starts++; if (ev) ev->push_back("act_on"); if (onStart) onStart(); return true;
  }
  void stopAll() override {
    if (!on) return;
    const uint32_t len = w->ms() - startMs; log.push_back({kind, startMs, w->ms(), dur}); on = false;
    if (kind == ActuatorKind::SOUND) { if (len > maxSound) maxSound = len; } else if (len > maxVib) maxVib = len;
    if (ev) ev->push_back("act_off");
  }
  bool anyActive() override { if (autoOff && on && (uint32_t)(w->ms() - startMs) >= dur) stopAll(); return on; }
};

struct TBase {
  InsecureTestAead* a; uint16_t seq = 0; uint32_t boot = 1;
  size_t send(const qc::Payload& p, uint8_t* out, size_t cap) { uint8_t pt[256]; size_t n = qc::encodePayload(p, pt, sizeof pt); qc::Header h; h.type = p.type; h.senderId = kBase; h.bootId = boot; h.txSeq = seq++; return qc::sealFrame(*a, h, pt, n, out, cap); }
  qc::Payload clear(uint32_t v) { qc::Payload p; p.type = 0x15; p.clear.configVersion = v; return p; }
  qc::Payload command(uint32_t seq2, uint16_t arg) { qc::Payload p; p.type = 0x20; p.cmd.cmdSeq = seq2; p.cmd.expiresAt = 1900000000u; p.cmd.argument = arg; p.cmd.command = 1; return p; }
};

struct Rig {
  SimWorld w; SimRadio radio; SimRng rng; qc::AirtimeBudget budget; LinkGate gate;
  FakeNvsBackend be; NvsStore store{&be}; InsecureTestAead aead; qc::CollarLink link; qc::Governor gov; qc::TelemetryQueue queue;
  FakeGnss gnss; FakeBattery batt; FakeTemp temp; FakeTimer timer; FakeAct act; std::vector<std::string> ev;
  BootLoopGuard guard; BootLoopRecord rec; ActuatorRtcFlag flag; GnssBudgetRecord brec, bcopy; TBase base; int persistWrites = 0; uint32_t maxStepMs = 0; uint32_t steps = 0;
  AppConfig cfg; CollarIo io; CollarApp app; MacDeps md; RadioMac mac;
  std::function<void()> perStep; std::function<void(uint32_t)> mover;
  static AppConfig mkCfg(bool live, bool quietUplinks, Profile prof = Profile::COW) { AppConfig c; c.profile = prof; c.actuatorsAvailable = live; c.buildUtcSec = 1700000000u; if (quietUplinks) { c.bootFastMs = c.bootSlowMs = 100000000u; } return c; }
  static CollarIo mkIo(Rig* r) {
    CollarIo i; i.clock = &r->w; i.gnss = &r->gnss; i.battery = &r->batt; i.temp = &r->temp; i.actuators = &r->act; i.timer = &r->timer; i.link = &r->link; i.gov = &r->gov;
    i.queue = &r->queue; i.aead = &r->aead; i.mac = &r->mac; i.bootGuard = &r->guard; i.bootRec = &r->rec; i.actFlag = &r->flag; i.budgetRec = &r->brec; i.budgetCopy = &r->bcopy; return i;
  }
  static MacDeps mkMd(Rig* r) { MacDeps d; d.radio = &r->radio; d.clock = &r->w; d.wait = &r->w; d.rng = &r->rng; d.gate = &r->gate; d.budget = &r->budget; d.observer = &r->app; return d; }
  explicit Rig(bool live = true, bool quietUplinks = true, uint32_t startMs = 1000, uint64_t seed = 5, bool radioPresent = true, Profile profile = Profile::COW)
      : radio(&w, seed), rng(seed + 1), cfg(mkCfg(live, quietUplinks, profile)), io(mkIo(this)), app(io, cfg), md(mkMd(this)), mac(md) {
    w.us_ = (uint64_t)startMs * 1000u;
    gnss.w = &w; gnss.t0Ms = w.ms(); gnss.ev = &ev; batt.ev = &ev; batt.w = &w; timer.w = &w; act.w = &w; act.ev = &ev; gate.link = &link; base.a = &aead;
    CHECK(qc::CollarLink::provision(&store, false, qc::BootFloor::brandNew())); CHECK(link.init(&store, kCollar, kBase, w.ms()));
    { qc::Governor t; t.init(&store, 0, 0); t.clearFaultAndResetCounters(); } CHECK(gov.init(&store, link.bootId(), w.ms()));
    queue.init(link.bootId()); budget.startAfterReboot(w.ms()); radio.avail = radioPresent; CHECK(mac.init(RadioConfig()) == radioPresent);
    memset(&rec, 0, sizeof rec); guard.onBoot(&rec, nullptr, ResetKind::POWER_ON); ActuatorRtcFlag::set(&flag, false); memset(&brec, 0xFF, sizeof brec); memset(&bcopy, 0, sizeof bcopy);   // garbage: the budget starts from its initial third of the reserve
    gnss.setD(300);
  }
  // a valid budget record with this level (call before the first step)
  void presetBudget(uint32_t sec) { brec.magic = GnssBudgetRecord::kMagic; brec.levelTicks = sec * 86400u; brec.lastRunSec = 0; brec.check = qc::crc32((const uint8_t*)&brec, offsetof(GnssBudgetRecord, check)); }
  void deliver(const qc::Payload& p, bool inRx = false) {
    uint8_t f[qc::kMaxFrame]; const size_t n = base.send(p, f, sizeof f); CHECK(n > 0); (void)inRx;
    link.onFrame(aead, f, n, w.ms(), true, 1800000000u);
  }
  void installFence(uint32_t version = 5, uint32_t validUntil = 2000000000u, uint8_t policy = qc::POLICY_SIGNALS_ENABLED) {
    uint8_t b[qc::kMaxBlob]; const size_t len = makeBlob(version, 51.17, 71.45, 4, b, sizeof b, validUntil, policy); CHECK(len > 0);
    qc::Payload bg; bg.type = 0x10; bg.begin.configVersion = version; bg.begin.totalBytes = (uint16_t)len; bg.begin.fragmentCount = (uint8_t)qc::fragmentCountFor(len); bg.begin.blobCrc = qc::crc32(b, len); deliver(bg);
    for (size_t i = 0; i < qc::fragmentCountFor(len); i++) { qc::Payload p; p.type = 0x11; p.frag.configVersion = version; p.frag.index = (uint8_t)i; p.frag.count = (uint8_t)qc::fragmentCountFor(len); p.frag.len = (uint8_t)qc::fragmentLen(len, (int)i); memcpy(p.frag.data, b + qc::fragmentOffset((int)i), p.frag.len); deliver(p); }
    qc::Payload c; c.type = 0x12; c.commit.configVersion = version; deliver(c);
    CHECK(link.hasConfig()); CHECK(!link.signalsInhibited());
  }
  void run(uint32_t ms) {
    const uint64_t endUs = w.us_ + (uint64_t)ms * 1000u;
    while (w.us_ < endUs) {
      const uint32_t sinceStart = (uint32_t)((w.us_ / 1000u) - 1000u); if (mover) mover(sinceStart);
      if (timer.armed && !timer.lost && (int32_t)(w.ms() - timer.atMs) >= 0) { timer.armed = false; app.exec().onTimer(); }
      const uint32_t s0 = w.ms(); uint32_t wk = app.step(); steps++; { const uint32_t dur = w.ms() - s0; if (dur > maxStepMs) maxStepMs = dur; }
      persistWrites += app.persistIfDue(&be);                       // what the board loop does after step()
      if (perStep) perStep();
      const uint64_t left = (endUs - w.us_) / 1000u; if (wk > left) wk = (uint32_t)left; if (wk == 0) wk = 1;
      w.advanceUs((uint64_t)wk * 1000u);
    }
  }
};
inline bool waitOn(Rig& r, uint32_t maxMs) { for (uint32_t t = 0; t < maxMs && !r.act.on; t += 20) r.run(20); return r.act.on; }
}  // namespace


