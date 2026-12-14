// Cross-language check: config blobs produced by the SERVER (server/src/collar-config, vectors in
// vectors/config-blobs.json) are parsed by the real qc::parseConfigBlob and must give the same fields and vertices.
#include "harness.h"
#include "../qc_lora.h"
#include <string>
#include <vector>

using namespace qc;

namespace {
int hexv(char c) { return c >= '0' && c <= '9' ? c - '0' : (c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1); }
}  // namespace

TEST(server_config_blobs_parse_with_the_real_parser) {
  std::string path = std::string(vectorsDir()) + "/blob-vectors.txt";
  FILE* f = fopen(path.c_str(), "r"); CHECK(f != nullptr); if (!f) return;
  static char line[8192];
  int ok = 0, neg = 0, max64 = 0, withFlags1 = 0, withFlags2 = 0;
  while (fgets(line, sizeof line, f)) {
    char name[64], expect[16], crc[16], hex[2048];
    unsigned version, validUntil, flags, margin, n; int used = 0;
    if (sscanf(line, "BLOBV %63s %15s %15s %u %u %u %u %u %2047s %n", name, expect, crc, &version, &validUntil, &flags, &margin, &n, hex, &used) < 9) continue;
    const size_t hl = strlen(hex);
    CHECK(hl % 2 == 0);
    std::vector<uint8_t> bytes(hl / 2);
    for (size_t i = 0; i < bytes.size(); i++) bytes[i] = (uint8_t)(hexv(hex[2 * i]) * 16 + hexv(hex[2 * i + 1]));
    // the server's CRC-32 equals the firmware's
    char got[16]; snprintf(got, sizeof got, "%08x", (unsigned)crc32(bytes.data(), bytes.size()));
    CHECK(strcmp(got, crc) == 0);
    GuardBuf g(bytes.size()); if (!bytes.empty()) memcpy(g.p, bytes.data(), bytes.size());
    ConfigBlob b;
    const BlobStatus st = parseConfigBlob(g.p, bytes.size(), &b);
    if (strcmp(expect, "OK") == 0) {
      CHECK_EQ((int)st, (int)BlobStatus::OK);
      if (st != BlobStatus::OK) { printf("  vector %s\n", name); continue; }
      CHECK_EQ(b.version, version); CHECK_EQ(b.validUntil, validUntil); CHECK_EQ(b.policyFlags, flags);
      CHECK_EQ(b.boundaryMarginM, margin); CHECK_EQ(b.vertexCount, n);
      CHECK_EQ(bytes.size(), 12u + 8u * n);
      const char* p = line + used;
      for (unsigned i = 0; i < n; i++) {
        long long la, lo; int u = 0;
        CHECK(sscanf(p, "%lld %lld%n", &la, &lo, &u) == 2); p += u;
        CHECK_EQ(b.v[i].lat, la); CHECK_EQ(b.v[i].lon, lo);
      }
      uint8_t re[600]; CHECK_EQ((int)buildConfigBlob(b, re, sizeof re), (int)bytes.size()); CHECK(memcmp(re, bytes.data(), bytes.size()) == 0);
      Geofence gf; CHECK(gf.load(b.v, b.vertexCount));  // the fence is usable, not just parseable
      if (n == 64) { CHECK_EQ(bytes.size(), kMaxBlob); max64++; }
      if (flags == 1) withFlags1++;
      if (flags == 2) withFlags2++;
      ok++;
    } else {
      const BlobStatus want = strcmp(expect, "FLAGS") == 0 ? BlobStatus::FLAGS : strcmp(expect, "LENGTH") == 0 ? BlobStatus::LENGTH : BlobStatus::GEOMETRY;
      CHECK_EQ((int)st, (int)want);
      neg++;
    }
  }
  fclose(f);
  CHECK(ok >= 7); CHECK(neg >= 4); CHECK(max64 >= 1); CHECK(withFlags1 >= 2); CHECK(withFlags2 >= 1);
}
