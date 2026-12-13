#include "qc_geofence.h"
#include <math.h>

namespace qc {

namespace {
constexpr double kPi = 3.14159265358979323846;
constexpr double kEarthR = 6371000.0;  // same radius as the server
constexpr float kMetresPerE7 = (float)(kPi / 180.0 * kEarthR * 1e-7);  // north-south metres per 1e-7 deg
constexpr int64_t kMaxExtentE7 = 5000000;   // 0.5 deg (~55 km) from the anchor: beyond this the projection is not trusted
constexpr int64_t kClampE7 = 16000000;      // float-exact range for differences (< 2^24)

int64_t clampDiff(int64_t d) { return d > kClampE7 ? kClampE7 : (d < -kClampE7 ? -kClampE7 : d); }

// exact integer geometry on local E7 offsets (|v| <= 1e7 => products < 1e15, no overflow)
int64_t crossI(int64_t ax, int64_t ay, int64_t bx, int64_t by, int64_t cx, int64_t cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}
bool onSeg(int64_t ax, int64_t ay, int64_t bx, int64_t by, int64_t px, int64_t py) {
  return (ax < bx ? ax : bx) <= px && px <= (ax > bx ? ax : bx) && (ay < by ? ay : by) <= py && py <= (ay > by ? ay : by);
}
int sgn(int64_t v) { return v > 0 ? 1 : (v < 0 ? -1 : 0); }
}  // namespace

Zone classifyDist(bool inside, float d, float speedKmh, const ZoneThresholds& t) {
  if (inside) {
    if (d > t.greenM) return Zone::GREEN;
    if (d > t.yellowM) return Zone::YELLOW;
    return Zone::ORANGE;
  }
  if (d > t.escapeM || (speedKmh == speedKmh && speedKmh > t.escapeSpeedKmh)) return Zone::ESCAPE;
  return Zone::RED;
}

Zone classifySigned(float s, float speedKmh, const ZoneThresholds& t) {
  return s >= 0.0f ? classifyDist(true, s, speedKmh, t) : classifyDist(false, -s, speedKmh, t);
}

void Geofence::clear() {
  valid_ = false; n_ = 0; anchorLat_ = 0; anchorLon_ = 0; cosA_ = 1.0f;
  for (int i = 0; i < kMaxVertices; i++) { x_[i] = 0; y_[i] = 0; }
}

void Geofence::project(int32_t latE7, int32_t lonE7, float* x, float* y) const {
  const int64_t dlat = clampDiff((int64_t)latE7 - (int64_t)anchorLat_);
  const int64_t dlon = clampDiff((int64_t)lonE7 - (int64_t)anchorLon_);
  *y = (float)dlat * kMetresPerE7;
  *x = (float)dlon * kMetresPerE7 * cosA_;
}

bool Geofence::load(const VertexE7* v, size_t n) {
  clear();
  if (!v || n < (size_t)kMinVertices || n > (size_t)kMaxVertices) return false;
  int64_t minLat = v[0].lat, maxLat = v[0].lat, minLon = v[0].lon, maxLon = v[0].lon;
  for (size_t i = 0; i < n; i++) {
    if (v[i].lat < -900000000 || v[i].lat > 900000000 || v[i].lon < -1800000000 || v[i].lon > 1800000000) return false;
    if (v[i].lat < minLat) minLat = v[i].lat;
    if (v[i].lat > maxLat) maxLat = v[i].lat;
    if (v[i].lon < minLon) minLon = v[i].lon;
    if (v[i].lon > maxLon) maxLon = v[i].lon;
  }
  if (maxLat - minLat > 2 * kMaxExtentE7 || maxLon - minLon > 2 * kMaxExtentE7) return false;
  const int64_t aLat = (minLat + maxLat) / 2, aLon = (minLon + maxLon) / 2;
  if (aLat < -850000000 || aLat > 850000000) return false;  // near the poles the projection is meaningless
  int64_t lx[kMaxVertices], ly[kMaxVertices];
  for (size_t i = 0; i < n; i++) { lx[i] = (int64_t)v[i].lon - aLon; ly[i] = (int64_t)v[i].lat - aLat; }
  for (size_t i = 0; i < n; i++)
    for (size_t j = i + 1; j < n; j++)
      if (lx[i] == lx[j] && ly[i] == ly[j]) return false;  // repeated vertex
  // non-zero area (shoelace, exact)
  int64_t area2 = 0;
  for (size_t i = 0; i < n; i++) { size_t k = (i + 1) % n; area2 += lx[i] * ly[k] - lx[k] * ly[i]; }
  if (area2 == 0) return false;
  // no self-intersection (non-adjacent edges share no point), same rule as server polygonProblem
  for (size_t i = 0; i < n; i++) {
    const size_t i2 = (i + 1) % n;
    for (size_t j = i + 1; j < n; j++) {
      if (j == i + 1 || (i == 0 && j == n - 1)) continue;
      const size_t j2 = (j + 1) % n;
      const int64_t d1 = crossI(lx[i], ly[i], lx[i2], ly[i2], lx[j], ly[j]);
      const int64_t d2 = crossI(lx[i], ly[i], lx[i2], ly[i2], lx[j2], ly[j2]);
      const int64_t d3 = crossI(lx[j], ly[j], lx[j2], ly[j2], lx[i], ly[i]);
      const int64_t d4 = crossI(lx[j], ly[j], lx[j2], ly[j2], lx[i2], ly[i2]);
      if (sgn(d1) * sgn(d2) < 0 && sgn(d3) * sgn(d4) < 0) return false;
      if ((d1 == 0 && onSeg(lx[i], ly[i], lx[i2], ly[i2], lx[j], ly[j])) ||
          (d2 == 0 && onSeg(lx[i], ly[i], lx[i2], ly[i2], lx[j2], ly[j2])) ||
          (d3 == 0 && onSeg(lx[j], ly[j], lx[j2], ly[j2], lx[i], ly[i])) ||
          (d4 == 0 && onSeg(lx[j], ly[j], lx[j2], ly[j2], lx[i2], ly[i2])))
        return false;
    }
  }
  anchorLat_ = (int32_t)aLat; anchorLon_ = (int32_t)aLon;
  cosA_ = (float)cos((double)anchorLat_ * 1e-7 * kPi / 180.0);
  for (size_t i = 0; i < n; i++) project(v[i].lat, v[i].lon, &x_[i], &y_[i]);
  n_ = n; valid_ = true;
  return true;
}

GeoEval Geofence::evaluate(int32_t latE7, int32_t lonE7, float accuracyM, float speedKmh,
                           const ZoneThresholds& t) const {
  GeoEval r;
  if (!valid_) return r;                                  // no fence -> UNKNOWN
  if (!(accuracyM <= t.maxAccuracyM)) return r;           // also catches NaN -> UNKNOWN
  if (latE7 < -900000000 || latE7 > 900000000 || lonE7 < -1800000000 || lonE7 > 1800000000) return r;
  float px, py;
  project(latE7, lonE7, &px, &py);
  bool inside = false;
  float minSq = INFINITY;
  for (size_t i = 0, j = n_ - 1; i < n_; j = i++) {
    const float xi = x_[i], yi = y_[i], xj = x_[j], yj = y_[j];
    if ((yi > py) != (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) inside = !inside;
    const float ex = xj - xi, ey = yj - yi;
    const float ax = px - xi, ay = py - yi;
    const float len2 = ex * ex + ey * ey;
    float tt = len2 > 0.0f ? (ax * ex + ay * ey) / len2 : 0.0f;
    tt = tt < 0.0f ? 0.0f : (tt > 1.0f ? 1.0f : tt);
    const float dx = ax - tt * ex, dy = ay - tt * ey;
    const float d2 = dx * dx + dy * dy;
    if (d2 < minSq) minSq = d2;
  }
  if (!(minSq < INFINITY)) return r;
  float d = sqrtf(minSq);
  d = floorf(d * 10.0f + 0.5f) / 10.0f;  // server rounds to 0.1 m before thresholds
  r.inside = inside; r.distM = d; r.signedM = inside ? d : -d;
  r.zone = classifyDist(inside, d, speedKmh, t);
  return r;
}

}  // namespace qc
