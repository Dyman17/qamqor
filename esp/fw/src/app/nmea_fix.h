// NMEA 0183 -> qc::Fix + UTC. Portable, no heap. Own parser (GGA, RMC, GSA) with mandatory checksum; no TinyGPSPlus.
//
// Epoch: the GGA and the RMC that carry the SAME time field. The epoch closes when the second of the pair arrives (either order), when
// a sentence with a different time arrives, or from poll() once the GGA is older than kCloseAfterMs (RMC missing: the fix is then
// reported without UTC). Rules:
//   - fix.valid needs GGA quality in {1,2,4,5} (0 none, 3 PPS, 6 dead reckoning, 7 manual, 8 simulation are NOT accepted), sane lat/lon
//     (lat N/S, lon E/W), satellites, HDOP > 0, no GSA "no fix" in the last 3 s, and, when the epoch's RMC is present, RMC status A.
//   - utcValid == (RMC present && status A && fix.valid && the UTC passed the jump filter). An RMC V invalidates that epoch's fix.
//   - "stuck": an epoch whose time field (including the fraction) equals the previous epoch's is dropped. Several epochs inside one
//     second (>1 Hz) have different fractions and are fine.
//   - UTC jump filter: lastUtc_ is updated only from RMC A with a valid fix. A UTC going backwards, or more than a day ahead of it, marks
//     the epoch invalid; a NEW base is accepted after 3 consecutive consistent epochs (each 0 or +1 s after the previous), so a receiver
//     that really restarted a day later recovers, and a single glitch (or an RMC V with date 060180) never latches.
// accuracyM = HDOP x 5 m [Д] (the Wi-Fi firmware used the same rule); fixMs = the caller's millis() when the epoch's GGA arrived.
#pragma once
#include "qc_zone_filter.h"
namespace qcfw {

struct NmeaEpoch {
  qc::Fix fix;
  bool utcValid = false;      // date and time known and trustworthy for this epoch
  uint32_t utcSec = 0;        // seconds since 1970-01-01 UTC, valid when utcValid
};

class NmeaFixBuilder {
 public:
  static constexpr size_t kMaxLine = 96;
  static constexpr uint32_t kCloseAfterMs = 300;     // GGA waits this long for its RMC before the epoch is closed without UTC
  static constexpr uint32_t kRebaseEpochs = 3;
  // Drops the partial line and the open epoch (bytes that piled up during a radio window are not "now", a power-cycled receiver starts a new stream).
  // The UTC jump-filter history (lastUtc_, the rebase candidate) and the diagnostic counters are KEPT: losing them on every reset would let the first
  // epoch after each radio window be accepted with any date (review nit). resetAll() is the full wipe.
  void reset();
  void resetAll() { *this = NmeaFixBuilder(); }
  // Feed raw bytes as they arrive. nowMs is the caller's monotonic ms (stamped on the fix when a GGA completes).
  void feed(const uint8_t* data, size_t n, uint32_t nowMs);
  // true once per closed epoch. Also closes a GGA-only epoch older than kCloseAfterMs.
  bool poll(NmeaEpoch* out, uint32_t nowMs);

  uint32_t badChecksum() const { return badChecksum_; }
  uint32_t overlong() const { return overlong_; }
  uint32_t stuck() const { return stuck_; }
  uint32_t utcJumps() const { return utcJumps_; }

  // helpers (public for tests)
  static bool checksumOk(const char* line, size_t len);                 // "$....*HH", no CR/LF
  static bool parseLatLonE7(const char* v, char hemi, bool lon, int32_t* out);   // lat: N/S only, lon: E/W only
  static bool daysToUtc(int y, int m, int d, int hh, int mm, int ss, uint32_t* out);

 private:
  struct Open {
    bool open = false; uint32_t key = 0;
    bool gga = false, ggaOk = false; qc::Fix fix; uint32_t ggaAtMs = 0;
    bool rmc = false, rmcActive = false, rmcDate = false; uint32_t rmcUtc = 0; float speedKmh = 0;
  };
  void line(const char* s, size_t n, uint32_t nowMs);
  void sentence(uint32_t key, uint32_t nowMs);
  void close();
  bool utcAccepted(uint32_t utc);
  char buf_[kMaxLine + 1];
  size_t len_ = 0;
  Open cur_;
  Open stage_;                                  // parsed sentence waiting to be merged (filled by line())
  bool gsaNoFix_ = false; uint32_t gsaAtMs_ = 0;
  bool pending_ = false; NmeaEpoch out_;
  bool haveLast_ = false; uint32_t lastKey_ = 0;
  bool haveUtc_ = false; uint32_t lastUtc_ = 0;
  uint32_t candUtc_ = 0, candCount_ = 0;
  uint32_t badChecksum_ = 0, overlong_ = 0, stuck_ = 0, utcJumps_ = 0;
  bool overflow_ = false;
};

}  // namespace qcfw
