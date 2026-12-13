// Local geofence: equirectangular projection around an anchor, point-in-polygon,
// signed distance to edges, zones. float32 metres; lat/lon differences are taken
// in int32/int64 1e-7 degrees BEFORE conversion to float.
// Status: host-tested only; not tested on hardware.
#pragma once
#include "qc_common.h"

namespace qc {

constexpr int kMaxVertices = 64;
constexpr int kMinVertices = 3;

struct VertexE7 { int32_t lat; int32_t lon; };  // degrees * 1e-7 (E7)

enum class Zone : uint8_t { GREEN = 0, YELLOW = 1, ORANGE = 2, RED = 3, ESCAPE = 4, UNKNOWN = 5 };

struct ZoneThresholds {
  float greenM = 20.0f;      // inside deeper than this: GREEN
  float yellowM = 5.0f;      // inside deeper than this: YELLOW, else ORANGE
  float escapeM = 100.0f;    // outside farther than this: ESCAPE
  float escapeSpeedKmh = 15.0f;  // outside and faster: ESCAPE (as server)
  float maxAccuracyM = 35.0f;    // worse than this: UNKNOWN
};

// Zone from signed distance s (metres, >=0 inside, <0 outside) -- shared by evaluate() and the filter.
Zone classifyDist(bool inside, float distM, float speedKmh, const ZoneThresholds& t);
Zone classifySigned(float s, float speedKmh, const ZoneThresholds& t);

struct GeoEval {
  Zone zone = Zone::UNKNOWN;
  bool inside = false;
  float distM = 0.0f;   // unsigned distance to nearest edge, rounded to 0.1 m like the server
  float signedM = 0.0f; // +inside / -outside
};

class Geofence {
 public:
  Geofence() { clear(); }
  void clear();
  // Open ring (no repeated closing vertex). Bad polygon (count, range, duplicates,
  // self-intersection, zero area, extent) => no fence (valid() == false).
  bool load(const VertexE7* v, size_t n);
  bool valid() const { return valid_; }
  size_t vertexCount() const { return n_; }
  GeoEval evaluate(int32_t latE7, int32_t lonE7, float accuracyM, float speedKmh,
                   const ZoneThresholds& t = ZoneThresholds()) const;
 private:
  void project(int32_t latE7, int32_t lonE7, float* x, float* y) const;
  bool valid_;
  size_t n_;
  int32_t anchorLat_, anchorLon_;
  float cosA_;
  float x_[kMaxVertices], y_[kMaxVertices];
};

}  // namespace qc
