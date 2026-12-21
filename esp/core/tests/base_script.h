// Transcript interpreter for the base-side parity tests (JS emulator BaseRadio <-> esp/core qc_base).
// One op per line, one result string per op; the SAME op language is implemented in JS by esp/emulator/tools/base-scenarios.mjs.
// Header-only; included by core/tests/test_base_golden.cpp and by esp/emulator/tools/base-driver.cpp. TEST ONLY: the AEAD here is a
// toy (NOT cryptography) that only has to bind key, nonce, header and ciphertext; real AES-CCM parity is checked by ccm-kat.json.
//
// Ops:  INIT <baseId> | ADD <code> <collarId> <keySeed> | REKEY <code> <collarId> <keySeed> | TIME <ms>
//       CACHE <code> <cfgVersion> <clear 0|1> <offeredAtMs> | CMD <code> <seq> <commandByte|-> <arg> <expiresAtSec> | NOCMD <code>
//       BLOB <code> <version> <hex> | NOBLOB <code> | UL <hexframe> | REBOOT | COLD | BUDGETREC <nowMs> <us> | FAULT <name> <n>
//       SILENT <0|1> | STOREFAIL <0|1> | CORRUPT <collarId> <byteIndex> | SETTLE | DUMP
#pragma once
#include "test_support.h"
#include "../qc_base.h"
#include <map>
#include <memory>
#include <sstream>
#include <string>
#include <vector>

namespace bscript {

struct ToyAead : qc::Aead {
  uint8_t key[16];
  explicit ToyAead(unsigned seed = 0) { for (int i = 0; i < 16; i++) key[i] = (uint8_t)((seed * 31u + (unsigned)i * 7u + 3u) & 0xFF); }
  static uint8_t ks(const uint8_t* key, const uint8_t* n, size_t i) { return (uint8_t)(key[i % 16] ^ n[i % qc::kNonceLen] ^ ((i * 131u) & 0xFF)); }
  void tag(const uint8_t* n, const uint8_t* aad, size_t al, const uint8_t* ct, size_t cl, uint8_t t[8]) const {
    uint32_t h1 = 2166136261u, h2 = 0x9747b28cu;
    auto mix = [&](uint8_t b) { h1 = (h1 ^ b) * 16777619u; h2 = (h2 ^ b) * 16777619u; };
    for (int i = 0; i < 16; i++) mix(key[i]);
    for (size_t i = 0; i < qc::kNonceLen; i++) mix(n[i]);
    for (size_t i = 0; i < al; i++) mix(aad[i]);
    mix(0xA5);
    for (size_t i = 0; i < cl; i++) mix(ct[i]);
    qc::putU32(t, h1); qc::putU32(t + 4, h2);
  }
  bool seal(const uint8_t* n, const uint8_t* aad, size_t al, const uint8_t* pt, size_t pl, uint8_t* ct, uint8_t* t) override {
    for (size_t i = 0; i < pl; i++) ct[i] = (uint8_t)(pt[i] ^ ks(key, n, i));
    tag(n, aad, al, ct, pl, t); return true;
  }
  bool open(const uint8_t* n, const uint8_t* aad, size_t al, const uint8_t* ct, size_t cl, const uint8_t* t, uint8_t* pt) override {
    uint8_t x[8]; tag(n, aad, al, ct, cl, x);
    if (memcmp(x, t, 8) != 0) return false;
    for (size_t i = 0; i < cl; i++) pt[i] = (uint8_t)(ct[i] ^ ks(key, n, i));
    return true;
  }
};

inline std::string hexOf(const uint8_t* p, size_t n) { static const char* d = "0123456789abcdef"; std::string s; for (size_t i = 0; i < n; i++) { s += d[p[i] >> 4]; s += d[p[i] & 15]; } return s; }
inline std::vector<uint8_t> unhex(const std::string& s) {
  std::vector<uint8_t> v; auto nib = [](char c) { return c >= 'a' ? c - 'a' + 10 : c >= 'A' ? c - 'A' + 10 : c - '0'; };
  for (size_t i = 0; i + 1 < s.size(); i += 2) v.push_back((uint8_t)((nib(s[i]) << 4) | nib(s[i + 1])));
  return v;
}

struct Script {
  MemStore store; std::unique_ptr<qc::BaseRadio> base; std::map<uint32_t, ToyAead> aeads; std::vector<std::pair<std::string, uint32_t>> provisioned;
  uint64_t now = 0; uint32_t baseId = 0;

  qc::BaseNow bn() const { qc::BaseNow n; n.monoMs = now; n.utcMs = now; return n; }
  int slotOfCode(const std::string& code) const { return base ? base->slotOfCode(code.c_str()) : -1; }

  static std::string num(long long v) { return std::to_string(v); }

  std::string run(const std::string& line) {
    std::istringstream in(line); std::string op; in >> op;
    if (op == "INIT") {
      unsigned long id; in >> id; baseId = (uint32_t)id; store = MemStore(); aeads.clear(); provisioned.clear(); base.reset(new qc::BaseRadio());
      qc::BaseCounters::provision(&store); base->begin(baseId, &store);
      return "INIT ok boot=" + num(base->bootId());
    }
    if (op == "TIME") { unsigned long long ms; in >> ms; now = ms; return "TIME"; }
    if (op == "ADD" || op == "REKEY") {
      std::string code; unsigned long id; unsigned seed; in >> code >> id >> seed;
      aeads[(uint32_t)id] = ToyAead(seed);   // std::map keeps node addresses stable; a re-key replaces the object in place
      const int s = op == "ADD" ? base->addCollar(code.c_str(), (uint32_t)id, &aeads[(uint32_t)id]) : base->rekeyCollar(code.c_str(), (uint32_t)id, &aeads[(uint32_t)id]);
      if (s >= 0 && op == "ADD") { bool known = false; for (auto& p : provisioned) if (p.second == (uint32_t)id) known = true; if (!known) provisioned.push_back({code, (uint32_t)id}); }
      return op + (s >= 0 ? " ok" : " FAIL");
    }
    if (op == "CACHE") {
      std::string code; unsigned long v; int clear; unsigned long long off; in >> code >> v >> clear >> off;
      const int s = slotOfCode(code); if (s < 0) return "CACHE nocollar";
      qc::BaseCache& k = base->cache((size_t)s); k.cfgVersion = (uint32_t)v; k.clear = clear != 0; k.offeredAtMs = off;
      return "CACHE";
    }
    if (op == "CMD") {
      std::string code, cb; unsigned long seq, arg, exp; in >> code >> seq >> cb >> arg >> exp;
      const int s = slotOfCode(code); if (s < 0) return "CMD nocollar";
      qc::BaseCommand& c = base->cache((size_t)s).command; c.present = true; c.seq = (uint32_t)seq; c.commandByte = cb == "-" ? 0 : (uint8_t)strtoul(cb.c_str(), nullptr, 10); c.argument = (uint16_t)arg; c.expiresAtSec = (uint32_t)exp;
      return "CMD";
    }
    if (op == "NOCMD") { std::string code; in >> code; const int s = slotOfCode(code); if (s >= 0) base->cache((size_t)s).command.present = false; return "NOCMD"; }
    if (op == "BLOB") {
      std::string code, h; unsigned long v; in >> code >> v >> h; const int s = slotOfCode(code); if (s < 0) return "BLOB nocollar";
      const std::vector<uint8_t> b = unhex(h); qc::BaseCache& k = base->cache((size_t)s);
      if (b.size() > qc::kMaxBlob) { k.hasBlob = true; k.blobVersion = (uint32_t)v; k.blobLen = 0xFFFF; return "BLOB oversize"; }   // transfer must refuse it
      k.hasBlob = true; k.blobVersion = (uint32_t)v; k.blobLen = (uint16_t)b.size(); if (!b.empty()) memcpy(k.blob, b.data(), b.size());
      return "BLOB";
    }
    if (op == "NOBLOB") { std::string code; in >> code; const int s = slotOfCode(code); if (s >= 0) base->cache((size_t)s).hasBlob = false; return "NOBLOB"; }
    if (op == "FAULT") { std::string name; int n; in >> name >> n; if (name == "wrongBlobCrc") base->faults.wrongBlobCrc = n; else base->faults.flipFragmentBit = n; return "FAULT"; }
    if (op == "SILENT") { int v; in >> v; base->silent = v != 0; return "SILENT"; }
    if (op == "BUDGETREC") { unsigned long long ms; unsigned long us; in >> ms >> us; base->budget.record((uint32_t)ms, (uint32_t)us); return "BUDGETREC"; }
    if (op == "CORRUPT") {
      unsigned long id; unsigned idx; in >> id >> idx; const int s = base->slotOfCollar((uint32_t)id);
      if (s >= 0) { auto& r = store.m[(int)(qc::kReplayRecordBase + s)]; if (idx < r.size()) r[idx] ^= 1; }
      return "CORRUPT";
    }
    if (op == "COLD") {   // power cycle: a NEW BaseRadio over the same store, collars restored in provisioning order (load-only)
      // the server data (what the bridge fetched) is re-delivered after the boot: the JS side keeps it in its `http` object, so copy it here
      std::map<std::string, qc::BaseCache> saved;
      for (auto& p : provisioned) { const int s = base->slotOfCollar(p.second); if (s >= 0) saved[p.first] = base->cache((size_t)s); }
      base.reset(new qc::BaseRadio()); base->begin(baseId, &store);
      int bad = 0;
      for (auto& p : provisioned) { const int s = base->restoreCollar(p.first.c_str(), p.second, &aeads[p.second]); if (s < 0 || base->collar((size_t)s)->replayBad) bad++; else base->cache((size_t)s) = saved[p.first]; }
      return "COLD boot=" + num(base->bootId()) + " bad=" + num(bad);
    }
    if (op == "REBOOT") { const bool ok = base->reboot(bn()); return std::string("REBOOT ") + (ok ? "ok" : "off") + " boot=" + num(base->bootId()); }
    if (op == "STOREFAIL") { int v; in >> v; store.failAllWrites = v != 0; return "STOREFAIL"; }
    if (op == "SETTLE") { while (base->outcomeCount()) base->removeOutcome(0); return "SETTLE"; }
    if (op == "UL") {
      std::string h; in >> h; const std::vector<uint8_t> f = unhex(h); qc::BaseUplink r;
      base->onUplink(f.data(), f.size(), bn(), &r);
      if (!r.ok) return std::string("UL ") + qc::baseRejectName(r.reason);
      std::string s = "UL ok ";
      s += r.hasDownlink ? hexOf(r.downlink, r.downlinkLen) : "-";
      s += " " + num(r.hasDownlink ? r.airUs : 0) + " " + num(r.hasDownlink ? r.downType : 0) + " ";
      if (!r.hasPkt) return s + "-";
      const qc::BaseTelemetryPkt& k = r.pkt;
      s += "p:" + num(k.seq) + ":" + num(k.bootId) + ":" + num(k.timeValid ? 1 : 0) + ":" + num(k.fixValid ? 1 : 0) + ":" + num(k.fixValid ? k.latE7 : 0) + ":" + num(k.fixValid ? k.lonE7 : 0) + ":" +
           num(k.fixValid ? k.accuracyM : -1) + ":" + num(k.hasCfg ? (long long)k.cfgVersion : -1) + ":" + num(k.hasSampleTime ? (long long)k.sampleTimeMs : -1);
      return s;
    }
    if (op == "DUMP") {
      std::string s = "DUMP";
      for (size_t i = 0; i < base->outcomeCount(); i++) {
        const qc::BaseOutcome& o = base->outcomeAt(i);
        s += "\nOUT " + std::string(base->collar(o.slot)->code) + " " + (o.isCfg ? "cfg " : "cmd ") + num(o.ackId) + " " + num(o.ackStatus) + " " + num(o.hasCfgVersion ? (long long)o.cfgVersion : -1) + " " +
             num(o.bootId) + " " + num(o.txSeq) + " " + num(o.hasHold ? (long long)o.holdUntilMs : -1);
      }
      for (size_t i = 0; i < base->eventCount(); i++) {
        const qc::BaseEvent& e = base->eventAt(i);
        s += "\nEV " + num((long long)e.t) + " " + qc::baseEventName(e.kind) + " " + (e.kind == qc::BaseEventKind::ENCODE_REFUSED ? std::string("-") : std::string(base->collar(e.slot)->code)) + " " + num(e.a) + " " + num(e.b);
      }
      s += "\nST rx=" + num(base->stats.rx) + " down=" + num(base->stats.downlinks) + " deferred=" + num(base->stats.budgetDeferred) + " ok=" + num(base->radioOk() ? 1 : 0);
      for (size_t r = 1; r < (size_t)qc::BaseReject::COUNT_; r++) if (base->stats.rejected[r]) s += std::string(" ") + qc::baseRejectName((qc::BaseReject)r) + "=" + num(base->stats.rejected[r]);
      return s;
    }
    return "?? " + op;
  }
};

}  // namespace bscript
