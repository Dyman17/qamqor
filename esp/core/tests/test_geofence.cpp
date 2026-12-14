#include "harness.h"
#include "../qc_geofence.h"
#include <math.h>
#include <string>
#include <vector>

using namespace qc;

namespace {
// 1000 x 1000 m square around lat 51.17 / lon 71.45 (Astana latitudes), coordinates in E7.
const double kLat = 51.17, kLon = 71.45;
int32_t latAt(double northM) { return (int32_t)llround((kLat + northM / 111194.9266) * 1e7); }
int32_t lonAt(double eastM) { return (int32_t)llround((kLon + eastM / (111194.9266 * cos(kLat * M_PI / 180))) * 1e7); }
void square(Geofence& g, double h = 500) {
  VertexE7 v[4] = {{latAt(-h), lonAt(-h)}, {latAt(-h), lonAt(h)}, {latAt(h), lonAt(h)}, {latAt(h), lonAt(-h)}};
  CHECK(g.load(v, 4));
}
}  // namespace

TEST(geofence_zones_by_distance_from_east_edge) {
  Geofence g; square(g);
  struct { double x; Zone z; } c[] = {
    {0, Zone::GREEN}, {470, Zone::GREEN}, {482, Zone::YELLOW}, {494, Zone::YELLOW}, {496, Zone::ORANGE},
    {499.9, Zone::ORANGE}, {504, Zone::RED}, {590, Zone::RED}, {610, Zone::ESCAPE}, {700, Zone::ESCAPE}};
  for (auto& k : c) CHECK_EQ((int)g.evaluate(latAt(0), lonAt(k.x), 5, 0).zone, (int)k.z);
}

TEST(geofence_signed_distance_and_rounding) {
  Geofence g; square(g);
  GeoEval e = g.evaluate(latAt(0), lonAt(480), 5, 0);
  CHECK(e.inside); CHECK_NEAR(e.distM, 20.0, 0.15); CHECK(e.signedM > 0);
  e = g.evaluate(latAt(0), lonAt(530), 5, 0);
  CHECK(!e.inside); CHECK_NEAR(e.distM, 30.0, 0.15); CHECK(e.signedM < 0);
  // corner: distance to a vertex, not to the infinite edge line
  e = g.evaluate(latAt(530), lonAt(540), 5, 0);
  CHECK_NEAR(e.distM, sqrt(30.0 * 30 + 40.0 * 40), 0.2);
}

TEST(geofence_accuracy_and_speed_rules_like_server) {
  Geofence g; square(g);
  CHECK_EQ((int)g.evaluate(latAt(0), lonAt(0), 35.0f, 0).zone, (int)Zone::GREEN);
  CHECK_EQ((int)g.evaluate(latAt(0), lonAt(0), 35.5f, 0).zone, (int)Zone::UNKNOWN);
  CHECK_EQ((int)g.evaluate(latAt(0), lonAt(0), NAN, 0).zone, (int)Zone::UNKNOWN);
  CHECK_EQ((int)g.evaluate(latAt(0), lonAt(510), 5, 20).zone, (int)Zone::ESCAPE);   // outside + fast
  CHECK_EQ((int)g.evaluate(latAt(0), lonAt(0), 5, 20).zone, (int)Zone::GREEN);      // inside + fast: still GREEN (as server)
  CHECK_EQ((int)g.evaluate(latAt(0), lonAt(510), 5, 15).zone, (int)Zone::RED);      // > 15 strictly
}

TEST(geofence_bad_polygon_is_no_fence) {
  Geofence g; VertexE7 v[70];
  CHECK(!g.load(v, 2));
  CHECK(!g.load(nullptr, 4));
  VertexE7 bow[4] = {{latAt(0), lonAt(0)}, {latAt(100), lonAt(100)}, {latAt(100), lonAt(0)}, {latAt(0), lonAt(100)}};
  CHECK(!g.load(bow, 4));
  CHECK(!g.valid());
  CHECK_EQ((int)g.evaluate(latAt(0), lonAt(0), 5, 0).zone, (int)Zone::UNKNOWN);
  VertexE7 dup[4] = {{latAt(0), lonAt(0)}, {latAt(0), lonAt(100)}, {latAt(0), lonAt(0)}, {latAt(100), lonAt(0)}};
  CHECK(!g.load(dup, 4));
  VertexE7 line[3] = {{latAt(0), lonAt(0)}, {latAt(0), lonAt(100)}, {latAt(0), lonAt(200)}};
  CHECK(!g.load(line, 3));
  VertexE7 range[3] = {{950000000, 0}, {0, 0}, {0, 10}};
  CHECK(!g.load(range, 3));
  VertexE7 big[3] = {{latAt(0), lonAt(0)}, {latAt(0) + 20000000, lonAt(0)}, {latAt(0), lonAt(0) + 20000000}};
  CHECK(!g.load(big, 3));   // extent beyond the trusted projection range
  // 65 vertices: above the collar limit
  VertexE7 many[65];
  for (int i = 0; i < 65; i++) { double a = 2 * M_PI * i / 65; many[i] = {latAt(300 * sin(a)), lonAt(300 * cos(a))}; }
  CHECK(!g.load(many, 65));
  CHECK(g.load(many, 64));
  // a failed load after a good one must clear the fence (fail closed)
  Geofence h; square(h); CHECK(h.valid());
  CHECK(!h.load(bow, 4)); CHECK(!h.valid());
}

TEST(geofence_concave_polygon) {
  // L shape: 800x300 base plus 300x600 arm; the notch must be OUTSIDE.
  Geofence g;
  VertexE7 v[6] = {{latAt(0), lonAt(0)}, {latAt(0), lonAt(800)}, {latAt(300), lonAt(800)},
                   {latAt(300), lonAt(300)}, {latAt(900), lonAt(300)}, {latAt(900), lonAt(0)}};
  CHECK(g.load(v, 6));
  CHECK(g.evaluate(latAt(150), lonAt(600), 5, 0).inside);
  CHECK(g.evaluate(latAt(700), lonAt(100), 5, 0).inside);
  GeoEval notch = g.evaluate(latAt(600), lonAt(600), 5, 0);
  CHECK(!notch.inside);
  CHECK_NEAR(notch.distM, 300.0, 0.5);   // nearest: the arm's inner edge x=300 at 300 m
  CHECK_EQ((int)notch.zone, (int)Zone::ESCAPE);
}

TEST(geofence_int32_subtraction_keeps_precision) {
  // 22 m pen near lon 179.9 / lat 51: float32 absolute degrees would have ~1 m resolution there.
  Geofence g; const int32_t la = 510000000, lo = 1799000000;
  const int32_t dLat = 2000, dLon = 3000;  // ~22 m x ~21 m
  VertexE7 v[4] = {{la, lo}, {la, lo + dLon}, {la + dLat, lo + dLon}, {la + dLat, lo}};
  CHECK(g.load(v, 4));
  // 1e-7 deg steps (1.1 cm) around the centre change the distance by ~1 cm and keep it exact
  float prev = -1;
  for (int k = 0; k < 20; k++) {
    GeoEval e = g.evaluate(la + dLat / 2, lo + 1000 + 10 * k, 3, 0);
    CHECK(e.inside);
    if (k > 0) CHECK(fabsf(e.distM - prev) < 0.25f);
    prev = e.distM;
  }
  // exact 4.0 m inside west edge: 4.0 m = 4/ (0.0111195 * cos(51)) E7 units
  const double perE7 = 0.011119492664 * cos(51.0001 * M_PI / 180);
  GeoEval e = g.evaluate(la + dLat / 2, lo + (int32_t)(4.0 / perE7), 3, 0);
  CHECK_NEAR(e.distM, 4.0, 0.15);
  // antimeridian-ish extreme: the same pen at lon 179.9 evaluated far away stays finite and ESCAPE
  CHECK_EQ((int)g.evaluate(la, -1799000000, 3, 0).zone, (int)Zone::ESCAPE);
}

namespace {
struct VPoly { bool collarValid; std::vector<VertexE7> v; };
struct VPt { int poly; int32_t lat, lon; float acc, speed; std::string zone; double dist; bool hasDist; };
bool loadVectors(std::vector<VPoly>& polys, std::vector<VPt>& pts) {
  std::string path = std::string(vectorsDir()) + "/geofence-vectors.txt";
  FILE* f = fopen(path.c_str(), "r");
  if (!f) return false;
  char line[8192];
  while (fgets(line, sizeof line, f)) {
    char* tok = strtok(line, " \n");
    if (!tok) continue;
    if (!strcmp(tok, "GEOPOLY")) {
      VPoly p; strtok(nullptr, " \n"); p.collarValid = atoi(strtok(nullptr, " \n")) != 0;
      int n = atoi(strtok(nullptr, " \n"));
      for (int i = 0; i < n; i++) { VertexE7 v; v.lat = atoi(strtok(nullptr, " \n")); v.lon = atoi(strtok(nullptr, " \n")); p.v.push_back(v); }
      polys.push_back(p);
    } else if (!strcmp(tok, "GEOPT")) {
      VPt q; q.poly = atoi(strtok(nullptr, " \n")); q.lat = atoi(strtok(nullptr, " \n")); q.lon = atoi(strtok(nullptr, " \n"));
      q.acc = (float)atof(strtok(nullptr, " \n")); q.speed = (float)atof(strtok(nullptr, " \n"));
      q.zone = strtok(nullptr, " \n"); const char* d = strtok(nullptr, " \n"); q.hasDist = strcmp(d, "x") != 0; q.dist = q.hasDist ? atof(d) : 0;
      pts.push_back(q);
    }
  }
  fclose(f);
  return true;
}
const char* zname(Zone z) { static const char* n[] = {"GREEN", "YELLOW", "ORANGE", "RED", "ESCAPE", "UNKNOWN"}; return n[(int)z]; }
}  // namespace

TEST(geofence_matches_server_vectors) {
  std::vector<VPoly> polys; std::vector<VPt> pts;
  CHECK(loadVectors(polys, pts));
  CHECK(pts.size() >= 300);
  std::vector<Geofence> fences(polys.size());
  for (size_t i = 0; i < polys.size(); i++) CHECK_EQ(fences[i].load(polys[i].v.data(), polys[i].v.size()), polys[i].collarValid);
  int zoneCompared = 0, zoneSkipped = 0, distCompared = 0, divergences = 0;
  for (auto& p : pts) {
    const Geofence& g = fences[p.poly];
    GeoEval e = g.evaluate(p.lat, p.lon, p.acc, p.speed);
    if (!polys[p.poly].collarValid) {
      // server's own validity differs only for the >64 vertex polygon (documented divergence)
      if (p.zone != "UNKNOWN") { divergences++; CHECK(std::string(zname(e.zone)) == "UNKNOWN"); }
      else CHECK(std::string(zname(e.zone)) == "UNKNOWN");
      continue;
    }
    if (p.zone == "UNKNOWN") { CHECK(std::string(zname(e.zone)) == "UNKNOWN"); zoneCompared++; continue; }
    CHECK(p.hasDist);
    distCompared++;
    CHECK_NEAR(e.distM, p.dist, 0.5);
    bool nearThr = false;
    for (double t : {0.0, 5.0, 20.0, 100.0}) if (fabs(p.dist - t) <= 0.5) nearThr = true;
    if (nearThr) { zoneSkipped++; continue; }
    zoneCompared++;
    if (std::string(zname(e.zone)) != p.zone) { printf("    zone mismatch poly=%d server=%s cpp=%s d=%.1f\n", p.poly, p.zone.c_str(), zname(e.zone), p.dist); }
    CHECK(std::string(zname(e.zone)) == p.zone);
  }
  printf("    vectors: %zu points, zone compared %d, skipped(near threshold) %d, distance compared %d, documented divergences %d\n",
         pts.size(), zoneCompared, zoneSkipped, distCompared, divergences);
  CHECK(zoneCompared > 150);
  CHECK(divergences >= 4);
}
