// P1: NvsStore over INvsBackend (FakeNvsBackend): error mapping, keys, partition rule, fault injection, power loss, erased partition.
#include "test_util.h"
#include "app/nvs_store.h"
#include "fakes/fake_nvs_backend.h"
using namespace qcfw;
using qc::StoreRecord; using qc::StoreRead;

TEST(nvs_store_roundtrip_and_key_layout) {
  FakeNvsBackend be; NvsStore s(&be);
  const StoreRecord ids[] = {StoreRecord::BOOT_COUNTER, StoreRecord::TX_STATE, StoreRecord::REPLAY_BASE, StoreRecord::CMD_STATE, StoreRecord::CONFIG_ACTIVE, StoreRecord::GOVERNOR};
  for (StoreRecord id : ids) {
    uint8_t w[20]; for (int i = 0; i < 20; i++) w[i] = (uint8_t)((int)id * 16 + i);
    CHECK(s.write(id, w, sizeof w));
    uint8_t r[32]; size_t n = 0;
    CHECK_EQ((int)s.read(id, r, sizeof r, &n), (int)StoreRead::OK); CHECK_EQ(n, 20); CHECK(memcmp(r, w, 20) == 0);
  }
  CHECK(be.has("qc", "r1")); CHECK(be.has("qc", "r3")); CHECK(be.has("qc", "r6")); CHECK_EQ(be.kv.size(), 6);
  for (const auto& kvp : be.kv) CHECK(kvp.first.rfind("qc/r", 0) == 0);
}

TEST(nvs_store_maps_not_found_and_errors) {
  FakeNvsBackend be; NvsStore s(&be); uint8_t b[16]; size_t n = 0;
  CHECK_EQ((int)s.read(StoreRecord::BOOT_COUNTER, b, sizeof b, &n), (int)StoreRead::NOT_FOUND);
  uint8_t w[8] = {1, 2, 3, 4, 5, 6, 7, 8};
  CHECK(s.write(StoreRecord::BOOT_COUNTER, w, 8));
  be.failAllReads = true;
  CHECK_EQ((int)s.read(StoreRecord::BOOT_COUNTER, b, sizeof b, &n), (int)StoreRead::ERROR);       // backend error is ERROR, not NOT_FOUND
  be.failAllReads = false;
  CHECK_EQ((int)s.read(StoreRecord::BOOT_COUNTER, b, 4, &n), (int)StoreRead::ERROR);              // short buffer
  CHECK_EQ((int)s.read(StoreRecord::BOOT_COUNTER, nullptr, 8, &n), (int)StoreRead::ERROR);
  CHECK_EQ((int)s.read(StoreRecord::BOOT_COUNTER, b, 8, nullptr), (int)StoreRead::ERROR);
  CHECK_EQ((int)s.read((StoreRecord)0, b, sizeof b, &n), (int)StoreRead::ERROR);                  // unknown ids
  CHECK_EQ((int)s.read((StoreRecord)7, b, sizeof b, &n), (int)StoreRead::ERROR);
  CHECK(!s.write((StoreRecord)0, w, 8)); CHECK(!s.write((StoreRecord)7, w, 8)); CHECK(!s.write(StoreRecord::GOVERNOR, nullptr, 3));
  NvsStore unbound(nullptr);
  CHECK_EQ((int)unbound.read(StoreRecord::BOOT_COUNTER, b, sizeof b, &n), (int)StoreRead::ERROR); CHECK(!unbound.write(StoreRecord::BOOT_COUNTER, w, 8));
  be.failAllWrites = true; CHECK(!s.write(StoreRecord::GOVERNOR, w, 8));
  be.failAllWrites = false; be.failWriteKey = "qc/r6"; CHECK(!s.write(StoreRecord::GOVERNOR, w, 8)); CHECK(s.write(StoreRecord::CMD_STATE, w, 8));
}

TEST(nvs_store_refuses_any_partition_but_qcnv) {
  // The default partition "nvs" is erased by arduino-esp32 initArduino() on errors: boot counter and identity must never live there.
  FakeNvsBackend be; be.label = "nvs"; NvsStore s(&be); uint8_t b[8] = {1}; size_t n = 0;
  CHECK(!s.write(StoreRecord::BOOT_COUNTER, b, 8));
  CHECK_EQ((int)s.read(StoreRecord::BOOT_COUNTER, b, 8, &n), (int)StoreRead::ERROR);
  CHECK_EQ(be.kv.size(), 0); CHECK_EQ(be.writes, 0);
  be.label = ""; CHECK(!s.write(StoreRecord::BOOT_COUNTER, b, 8));
  be.label = "qcnv"; CHECK(s.write(StoreRecord::BOOT_COUNTER, b, 8));
}

TEST(fake_nvs_power_loss_old_new_never_a_mix) {
  const uint8_t oldv[8] = {1, 1, 1, 1, 1, 1, 1, 1}, newv[8] = {2, 2, 2, 2, 2, 2, 2, 2};
  for (int mode = 0; mode < 2; mode++) {
    FakeNvsBackend be; NvsStore s(&be);
    CHECK(s.write(StoreRecord::BOOT_COUNTER, oldv, 8));
    be.armPowerLoss(0, mode == 0 ? FakeNvsBackend::Cut::OLD : FakeNvsBackend::Cut::NEW);
    CHECK(!s.write(StoreRecord::BOOT_COUNTER, newv, 8));       // reported as failure either way
    CHECK(!s.write(StoreRecord::CMD_STATE, newv, 8));          // dead until the next boot
    CHECK(be.dead());
    uint8_t r[8]; size_t n = 0; CHECK_EQ((int)s.read(StoreRecord::BOOT_COUNTER, r, 8, &n), (int)StoreRead::OK);
    CHECK(memcmp(r, mode == 0 ? oldv : newv, 8) == 0);          // old or new, nothing else
    CHECK(!be.has("qc", "r4"));
    be.restorePower(); CHECK(s.write(StoreRecord::CMD_STATE, newv, 8));
  }
}

TEST(fake_nvs_erased_partition_reads_as_missing_and_is_not_recreated) {
  FakeNvsBackend be; NvsStore s(&be); uint8_t w[8] = {9, 9, 9, 9, 9, 9, 9, 9};
  CHECK(s.write(StoreRecord::BOOT_COUNTER, w, 8));
  const int writesBefore = be.writes;
  be.eraseAll(); CHECK_EQ(be.erasedByCore, 1);
  uint8_t r[8]; size_t n = 0;
  CHECK_EQ((int)s.read(StoreRecord::BOOT_COUNTER, r, 8, &n), (int)StoreRead::NOT_FOUND);
  CHECK_EQ(be.writes, writesBefore); CHECK_EQ(be.kv.size(), 0);   // the store itself never writes on read
}

TEST(nvs_store_base_replay_slots_use_their_own_keys) {
  FakeNvsBackend be; NvsStore s(&be);
  for (int slot = 0; slot < 16; slot++) {
    const uint8_t w[3] = {(uint8_t)slot, 1, 2}; CHECK(s.write((StoreRecord)(0x40 + slot), w, sizeof w));
  }
  CHECK(be.has("qc", "p0")); CHECK(be.has("qc", "p9")); CHECK(be.has("qc", "pa")); CHECK(be.has("qc", "pf")); CHECK_EQ(be.kv.size(), 16);
  uint8_t r[8]; size_t n = 0; CHECK_EQ((int)s.read((StoreRecord)0x4B, r, sizeof r, &n), (int)StoreRead::OK); CHECK_EQ(n, 3); CHECK_EQ(r[0], 11);
  CHECK(!s.write((StoreRecord)0x50, r, 3)); CHECK(!s.write((StoreRecord)0x3F, r, 3)); CHECK(!s.write((StoreRecord)0, r, 3));   // outside 1..6 and 0x40..0x4F: refused
}
