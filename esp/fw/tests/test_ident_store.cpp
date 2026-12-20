// P1: IdentityStore (one checksummed blob, atomic) over FakeNvsBackend. Keys here are FAKE test patterns.
#include "test_util.h"
#include "app/ident_store.h"
#include "fakes/fake_nvs_backend.h"
using namespace qcfw;

namespace {
Identity mk(uint8_t salt = 0x30) {
  Identity id; id.collarId = 0x01020304u + salt; id.baseId = 0xBA5E0001u; id.profile = AnimalProfile::SHEEP; id.pinRevision = 2;
  for (int i = 0; i < 16; i++) id.key[i] = (uint8_t)(salt + i);
  return id;
}
bool same(const Identity& a, const Identity& b) { return a.collarId == b.collarId && a.baseId == b.baseId && a.profile == b.profile && a.pinRevision == b.pinRevision && memcmp(a.key, b.key, 16) == 0; }
}

TEST(ident_roundtrip_and_absent) {
  FakeNvsBackend be; IdentityStore s(&be); Identity r;
  CHECK_EQ((int)s.load(&r), (int)IdentLoad::ABSENT); CHECK_EQ(r.collarId, 0);
  const Identity id = mk();
  CHECK(s.write(id));
  CHECK_EQ((int)s.load(&r), (int)IdentLoad::OK); CHECK(same(r, id));
  CHECK_EQ(be.kv.size(), 1); CHECK(be.has("ident", "id1"));
}

TEST(ident_validation_refuses_before_writing) {
  FakeNvsBackend be; IdentityStore s(&be);
  Identity a = mk(); a.collarId = 0; CHECK(!s.write(a));
  Identity b = mk(); b.baseId = 0; CHECK(!s.write(b));
  Identity c = mk(); memset(c.key, 0, 16); CHECK(!s.write(c));
  Identity d = mk(); d.profile = (AnimalProfile)9; CHECK(!s.write(d));
  CHECK_EQ(be.kv.size(), 0); CHECK_EQ(be.writes, 0);
  CHECK_EQ((int)s.load(nullptr), (int)IdentLoad::ERROR);
}

TEST(ident_every_single_bit_flip_is_detected) {
  uint8_t blob[IdentityStore::kBlobLen]; const Identity id = mk();
  CHECK_EQ(IdentityStore::encode(id, blob), IdentityStore::kBlobLen);
  Identity r;
  CHECK_EQ((int)IdentityStore::decode(blob, sizeof blob, &r), (int)IdentLoad::OK);
  for (size_t i = 0; i < sizeof blob; i++) for (int bit = 0; bit < 8; bit++) {
    uint8_t t[IdentityStore::kBlobLen]; memcpy(t, blob, sizeof t); t[i] ^= (uint8_t)(1 << bit);
    Identity x; CHECK_EQ((int)IdentityStore::decode(t, sizeof t, &x), (int)IdentLoad::CORRUPT);
    CHECK_EQ(x.collarId, 0); uint8_t z = 0; for (int k = 0; k < 16; k++) z |= x.key[k]; CHECK_EQ(z, 0);   // nothing leaks out of a bad blob
  }
  Identity x;
  CHECK_EQ((int)IdentityStore::decode(blob, sizeof blob - 1, &x), (int)IdentLoad::CORRUPT);
  uint8_t longer[IdentityStore::kBlobLen + 1]; memcpy(longer, blob, sizeof blob); longer[sizeof blob] = 0;
  CHECK_EQ((int)IdentityStore::decode(longer, sizeof longer, &x), (int)IdentLoad::CORRUPT);
}

TEST(ident_backend_failures_are_errors_and_old_identity_survives) {
  FakeNvsBackend be; IdentityStore s(&be); const Identity a = mk(0x30), b = mk(0x50); Identity r;
  CHECK(s.write(a));
  be.failAllWrites = true; CHECK(!s.write(b)); be.failAllWrites = false;
  CHECK_EQ((int)s.load(&r), (int)IdentLoad::OK); CHECK(same(r, a));
  be.failAllReads = true; CHECK_EQ((int)s.load(&r), (int)IdentLoad::ERROR); CHECK_EQ(r.collarId, 0); be.failAllReads = false;
  be.lieOnWrite = true; CHECK(!s.write(b)); be.lieOnWrite = false;                // OK reported, nothing stored: read-back catches it
  be.corruptOnWrite = true; CHECK(!s.write(b)); be.corruptOnWrite = false;       // stored wrong: read-back catches it
  CHECK_EQ((int)s.load(&r), (int)IdentLoad::CORRUPT);                             // ...and the damage is visible, not trusted
  CHECK(s.write(b)); CHECK_EQ((int)s.load(&r), (int)IdentLoad::OK); CHECK(same(r, b));
}

TEST(ident_power_loss_is_old_or_new_and_torn_is_corrupt) {
  const Identity a = mk(0x30), b = mk(0x50);
  for (int mode = 0; mode < 3; mode++) {
    FakeNvsBackend be; IdentityStore s(&be); Identity r;
    CHECK(s.write(a));
    be.armPowerLoss(0, mode == 0 ? FakeNvsBackend::Cut::OLD : mode == 1 ? FakeNvsBackend::Cut::NEW : FakeNvsBackend::Cut::TORN);
    CHECK(!s.write(b));
    be.restorePower();
    const IdentLoad res = s.load(&r);
    if (mode == 0) { CHECK_EQ((int)res, (int)IdentLoad::OK); CHECK(same(r, a)); }
    else if (mode == 1) { CHECK_EQ((int)res, (int)IdentLoad::OK); CHECK(same(r, b)); }
    else CHECK_EQ((int)res, (int)IdentLoad::CORRUPT);       // never a mix of new key and old id
  }
}

TEST(ident_refuses_default_partition_and_erased_partition_is_absent) {
  FakeNvsBackend bad; bad.label = "nvs"; IdentityStore sb(&bad); Identity r;
  CHECK(!sb.write(mk())); CHECK_EQ((int)sb.load(&r), (int)IdentLoad::ERROR); CHECK_EQ(bad.kv.size(), 0);
  FakeNvsBackend be; IdentityStore s(&be); CHECK(s.write(mk()));
  be.eraseAll();
  CHECK_EQ((int)s.load(&r), (int)IdentLoad::ABSENT);   // reported missing, never silently re-created
  CHECK_EQ(be.kv.size(), 0);
}
