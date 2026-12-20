// P1: boot self-test (KAT) and the collar boot gate. A failed KAT, a missing/corrupt identity or any store failure leaves the radio OFF.
#include "test_util.h"
#include "app/collar_boot.h"
#include "fakes/fake_nvs_backend.h"
#include "platform/esp32/aead_mbedtls.h"
using namespace qcfw;

namespace {
// Lies in a way a broken cipher would.
struct BrokenAead : IKeyedAead {
  MbedtlsAead real; int mode;   // 0 seal garbles ct, 1 open accepts anything, 2 seal garbles tag, 3 setKey always fails, 4 setKey fails only for the device key
  explicit BrokenAead(int m) : mode(m) {}
  bool setKey(const uint8_t k[16]) override { if (mode == 3 || (mode == 4 && k[0] == 0x70)) return false; return real.setKey(k); }
  void clearKey() override { real.clearKey(); }
  bool seal(const uint8_t* n, const uint8_t* a, size_t al, const uint8_t* p, size_t pl, uint8_t* c, uint8_t* t) override {
    bool r = real.seal(n, a, al, p, pl, c, t); if (mode == 0 && pl) c[0] ^= 1; if (mode == 2) t[3] ^= 0x80; return r;
  }
  bool open(const uint8_t* n, const uint8_t* a, size_t al, const uint8_t* c, size_t cl, const uint8_t* t, uint8_t* p) override {
    if (mode == 1) { memcpy(p, c, cl); return true; }
    return real.open(n, a, al, c, cl, t, p);
  }
};
struct Rig {
  FakeNvsBackend be; NvsStore store{&be}; MbedtlsAead aead; qc::CollarLink link; IdentityStore ids{&be};
  Rig(bool withIdentity = true) {
    CHECK(qc::CollarLink::provision(&store, false, qc::BootFloor::brandNew()));
    if (withIdentity) { Identity id; id.collarId = 0xC011A5; id.baseId = 0xBA5E01; id.profile = AnimalProfile::COW; for (int i = 0; i < 16; i++) id.key[i] = (uint8_t)(0x70 + i); CHECK(ids.write(id)); }
    be.writes = 0;
  }
  bool keyed() { uint8_t n[13] = {0}, a[12] = {0}, p[4] = {1, 2, 3, 4}, c[4], t[8]; return aead.seal(n, a, 12, p, 4, c, t); }
};
}

TEST(selftest_passes_with_the_adapter_and_leaves_no_key) {
  MbedtlsAead a;
  CHECK(aeadSelfTest(a));
  uint8_t n[13] = {0}, ad[12] = {0}, p[4] = {1, 2, 3, 4}, c[4], t[8];
  CHECK(!a.seal(n, ad, 12, p, 4, c, t));   // key cleared afterwards
}

TEST(selftest_fails_on_corrupted_vectors_and_broken_ciphers) {
  MbedtlsAead a;
  for (int field = 0; field < 5; field++) for (int which = 0; which < 2; which++) {
    AeadKat k[2]; memcpy(k, kBuiltinKats, sizeof k);
    uint8_t* target = field == 0 ? k[which].key : field == 1 ? k[which].nonce : field == 2 ? k[which].ct : field == 3 ? k[which].tag : k[which].aad;
    target[0] ^= 0x01;
    CHECK(!aeadSelfTest(a, k, 2));
  }
  { AeadKat k[2]; memcpy(k, kBuiltinKats, sizeof k); k[1].pt[5] ^= 4; CHECK(!aeadSelfTest(a, k, 2)); }
  { AeadKat k[2]; memcpy(k, kBuiltinKats, sizeof k); k[0].ptLen = 33; CHECK(!aeadSelfTest(a, k, 2)); }
  CHECK(!aeadSelfTest(a, nullptr, 2)); CHECK(!aeadSelfTest(a, kBuiltinKats, 0));
  for (int m = 0; m < 4; m++) { BrokenAead b(m); CHECK(!aeadSelfTest(b)); }
}

TEST(boot_gate_ok_installs_key_and_inits_link) {
  Rig r; CHECK(!r.keyed());
  CHECK_EQ((int)collarBoot(r.aead, &r.be, &r.store, &r.link, 0), (int)BootStatus::OK);
  CHECK(r.link.radioOk()); CHECK_EQ(r.link.bootId(), 1); CHECK(r.keyed());
}

TEST(boot_gate_failed_selftest_keeps_radio_off_and_touches_nothing) {
  Rig r; AeadKat bad[2]; memcpy(bad, kBuiltinKats, sizeof bad); bad[0].ct[2] ^= 0x10;
  CHECK_EQ((int)collarBoot(r.aead, &r.be, &r.store, &r.link, 0, bad, 2), (int)BootStatus::SELFTEST_FAILED);
  CHECK(!r.link.radioOk()); CHECK(r.link.signalsInhibited()); CHECK(!r.keyed()); CHECK_EQ(r.be.writes, 0);   // boot counter NOT consumed
  BrokenAead b(0);
  CHECK_EQ((int)collarBoot(b, &r.be, &r.store, &r.link, 0), (int)BootStatus::SELFTEST_FAILED); CHECK(!r.link.radioOk()); CHECK_EQ(r.be.writes, 0);
}

TEST(boot_gate_missing_or_corrupt_identity_never_recreated) {
  { Rig r(false); CHECK_EQ((int)collarBoot(r.aead, &r.be, &r.store, &r.link, 0), (int)BootStatus::IDENTITY_ABSENT);
    CHECK(!r.link.radioOk()); CHECK(!r.keyed()); CHECK_EQ(r.be.writes, 0); CHECK(!r.be.has("ident", "id1")); }
  { Rig r; r.be.kv["ident/id1"][5] ^= 1; CHECK_EQ((int)collarBoot(r.aead, &r.be, &r.store, &r.link, 0), (int)BootStatus::IDENTITY_CORRUPT); CHECK(!r.link.radioOk()); CHECK_EQ(r.be.writes, 0); }
  { Rig r; r.be.failReadKey = "ident/id1"; CHECK_EQ((int)collarBoot(r.aead, &r.be, &r.store, &r.link, 0), (int)BootStatus::IDENTITY_ERROR); CHECK(!r.link.radioOk()); }
}

TEST(boot_gate_partition_erased_by_someone_else_keeps_radio_off) {
  Rig r; CHECK_EQ((int)collarBoot(r.aead, &r.be, &r.store, &r.link, 0), (int)BootStatus::OK);
  r.be.eraseAll(); r.be.writes = 0;
  qc::CollarLink l2; MbedtlsAead a2;
  CHECK_EQ((int)collarBoot(a2, &r.be, &r.store, &l2, 0), (int)BootStatus::IDENTITY_ABSENT);
  CHECK(!l2.radioOk()); CHECK(l2.signalsInhibited()); CHECK_EQ(r.be.writes, 0); CHECK_EQ(r.be.kv.size(), 0);
  // identity present but the counters gone: the link refuses (nonce safety), nothing is invented
  Rig r2; r2.be.kv.erase("qc/r1");
  CHECK_EQ((int)collarBoot(r2.aead, &r2.be, &r2.store, &r2.link, 0), (int)BootStatus::LINK_INIT_FAILED);
  CHECK(!r2.link.radioOk()); CHECK(!r2.keyed()); CHECK_EQ(r2.be.writes, 0);
}

TEST(boot_gate_store_failures_leave_radio_off) {
  { Rig r; r.be.failAllWrites = true; CHECK_EQ((int)collarBoot(r.aead, &r.be, &r.store, &r.link, 0), (int)BootStatus::LINK_INIT_FAILED); CHECK(!r.link.radioOk()); CHECK(!r.keyed()); }
  { Rig r; r.be.failReadKey = "qc/r1"; CHECK_EQ((int)collarBoot(r.aead, &r.be, &r.store, &r.link, 0), (int)BootStatus::LINK_INIT_FAILED); CHECK(!r.link.radioOk()); }
  { Rig r; r.be.lieOnWrite = true; CHECK_EQ((int)collarBoot(r.aead, &r.be, &r.store, &r.link, 0), (int)BootStatus::LINK_INIT_FAILED); CHECK(!r.link.radioOk()); }  // read-back mismatch
  { Rig r; BrokenAead b(3); CHECK_EQ((int)collarBoot(b, &r.be, &r.store, &r.link, 0), (int)BootStatus::SELFTEST_FAILED); }
  // the cipher passes the self-test but refuses the device key: KEY_FAILED, and the boot counter is NOT consumed
  { Rig r; BrokenAead b(4); CHECK_EQ((int)collarBoot(b, &r.be, &r.store, &r.link, 0), (int)BootStatus::KEY_FAILED);
    CHECK(!r.link.radioOk()); CHECK(r.link.signalsInhibited()); CHECK_EQ(r.be.writes, 0); uint8_t n[13] = {0}, a[12] = {0}, p[4] = {1, 2, 3, 4}, c[4], t[8]; CHECK(!b.seal(n, a, 12, p, 4, c, t)); }
  { Rig r; r.be.initError = FakeNvsBackend::InitError::NO_FREE_PAGES; CHECK(!r.be.begin()); CHECK_EQ((int)collarBoot(r.aead, &r.be, &r.store, &r.link, 0), (int)BootStatus::IDENTITY_ERROR); CHECK(!r.link.radioOk()); CHECK_EQ(r.be.writes, 0); }
}
