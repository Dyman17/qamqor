// Golden-frame generator: links the REAL esp/core codec (qc_lora, qc_crc32, qc_geofence) and answers one query per stdin line.
// Built by gen-golden.mjs into a temp directory; nothing here is part of esp/core. The AEAD is a recording identity (NOT crypto):
// it only shows header/AAD/nonce/payload layout; the real AES-128-CCM lives in the emulator and is checked against RFC 3610 there.
#include <stdio.h>
#include <stdlib.h>
#include <string>
#include <vector>
#include <sstream>
#include <iostream>
#include "qc_lora.h"
using namespace qc;

struct IdAead : Aead {
  uint8_t lastNonce[kNonceLen]; std::vector<uint8_t> lastAad;
  bool seal(const uint8_t* n, const uint8_t* aad, size_t al, const uint8_t* pt, size_t pl, uint8_t* ct, uint8_t* tag) override {
    memcpy(lastNonce, n, kNonceLen); lastAad.assign(aad, aad + al);
    memcpy(ct, pt, pl); memset(tag, 0, kMicLen); return true;
  }
  bool open(const uint8_t* n, const uint8_t* aad, size_t al, const uint8_t* ct, size_t cl, const uint8_t* tag, uint8_t* pt) override {
    memcpy(lastNonce, n, kNonceLen); lastAad.assign(aad, aad + al);
    for (size_t i = 0; i < kMicLen; i++) if (tag[i] != 0) return false;
    memcpy(pt, ct, cl); return true;
  }
};

static std::string hex(const uint8_t* p, size_t n) { static const char* d = "0123456789abcdef"; std::string s; for (size_t i = 0; i < n; i++) { s += d[p[i] >> 4]; s += d[p[i] & 15]; } return s; }
static std::vector<uint8_t> unhex(const std::string& s) { std::vector<uint8_t> v; for (size_t i = 0; i + 1 < s.size(); i += 2) v.push_back((uint8_t)strtoul(s.substr(i, 2).c_str(), nullptr, 16)); return v; }

int main() {
  std::string line;
  while (std::getline(std::cin, line)) {
    std::istringstream in(line); std::string op; in >> op;
    if (op == "PAYLOAD") {
      unsigned type; std::string h; in >> type >> h; auto b = unhex(h);
      Payload p; uint8_t out[300];
      if (!decodePayload((uint8_t)type, b.data(), b.size(), &p)) { puts("bad"); continue; }
      size_t n = encodePayload(p, out, sizeof out);
      printf("ok %s\n", hex(out, n).c_str());
    } else if (op == "HEADER") {
      std::string h; in >> h; auto b = unhex(h); Header hd;
      if (!decodeHeader(b.data(), b.size(), &hd)) { puts("bad"); continue; }
      uint8_t o[kHeaderLen]; encodeHeader(hd, o); printf("ok %s\n", hex(o, kHeaderLen).c_str());
    } else if (op == "BLOB") {
      std::string h; in >> h; auto b = unhex(h); ConfigBlob blob;
      BlobStatus s = parseConfigBlob(b.data(), b.size(), &blob);
      const char* names[] = {"OK", "LENGTH", "FLAGS", "GEOMETRY"};
      printf("%s\n", names[(int)s]);
    } else if (op == "SEAL") {
      unsigned type; unsigned long sender, boot; unsigned seq; std::string h; in >> type >> sender >> boot >> seq >> h; auto pt = unhex(h);
      IdAead a; Header hd; hd.type = (uint8_t)type; hd.senderId = (uint32_t)sender; hd.bootId = (uint32_t)boot; hd.txSeq = (uint16_t)seq;
      uint8_t out[300]; size_t n = sealFrame(a, hd, pt.data(), pt.size(), out, sizeof out);
      if (!n) { puts("bad"); continue; }
      printf("ok %s %s\n", hex(out, n).c_str(), hex(a.lastNonce, kNonceLen).c_str());
    } else if (op == "OPEN") {
      std::string h; in >> h; auto f = unhex(h); IdAead a; Header hd; uint8_t pt[300]; size_t n = 0;
      OpenResult r = openFrame(a, f.data(), f.size(), &hd, pt, sizeof pt, &n);
      const char* names[] = {"OK", "BAD_LENGTH", "BAD_HEADER", "BAD_MIC"};
      if (r == OpenResult::OK) printf("OK %u %lu %lu %u %s\n", hd.type, (unsigned long)hd.senderId, (unsigned long)hd.bootId, hd.txSeq, hex(pt, n).c_str());
      else printf("%s\n", names[(int)r]);
    } else if (op == "AIR") {
      unsigned pl; in >> pl; printf("%u\n", airtimeUs(pl));
    } else if (op == "FRAG") {
      unsigned total, idx; in >> total >> idx; printf("%u %u %u %u\n", (unsigned)fragmentCountFor(total), (unsigned)fragmentOffset(idx), (unsigned)fragmentLen(total, idx), 0u);
    } else if (op == "REPLAY") {
      ReplayWindow w; std::string tok; std::string res;
      while (in >> tok) {
        size_t c = tok.find(':'); uint32_t boot = (uint32_t)strtoul(tok.substr(0, c).c_str(), nullptr, 10); uint16_t seq = (uint16_t)strtoul(tok.substr(c + 1).c_str(), nullptr, 10);
        ReplayVerdict v = w.check(boot, seq);
        const char* names[] = {"ACCEPT", "ACCEPT_NEW_BOOT", "DUPLICATE", "TOO_OLD", "BOOT_ROLLBACK"};
        res += names[(int)v]; res += ",";
        if (v == ReplayVerdict::ACCEPT || v == ReplayVerdict::ACCEPT_NEW_BOOT) w.commit(boot, seq);
      }
      uint8_t s[ReplayWindow::kSerialLen]; w.serialize(s); printf("%s %s\n", res.c_str(), hex(s, sizeof s).c_str());
    } else if (op == "BUDGET") {
      // BUDGET <permille> then pairs "nowMs:airtimeUs": canTransmit -> record when allowed; prints verdicts + usedUs at the end
      unsigned pm; in >> pm; AirtimeBudget b(pm); std::string tok; std::string res; uint32_t last = 0;
      while (in >> tok) {
        size_t c = tok.find(':'); uint32_t now = (uint32_t)strtoul(tok.substr(0, c).c_str(), nullptr, 10); uint32_t us = (uint32_t)strtoul(tok.substr(c + 1).c_str(), nullptr, 10);
        bool ok = b.canTransmit(now, us); if (ok) b.record(now, us); res += ok ? "1" : "0"; last = now;
      }
      printf("%s %u\n", res.c_str(), b.usedUs(last));
    }
    fflush(stdout);
  }
  return 0;
}
