// Host fake of the ESP32 NVS partition "qcnv" with fault injection. TEST ONLY.
#pragma once
#include "hal/nvs_backend.h"
#include <map>
#include <string>
#include <vector>

struct FakeNvsBackend : qcfw::INvsBackend {
  // Storage keyed "ns/key". May point at external storage (not used now).
  std::map<std::string, std::vector<uint8_t>> kv;
  std::string label = qcfw::kQcPartition;       // set to "nvs" to model the DEFAULT partition (the stores must refuse it)

  // counters
  int reads = 0, writes = 0;                    // successful reads / writes that reached storage
  std::map<std::string, int> writeCounts;       // per "ns/key"
  int erasedByCore = 0;                         // times eraseAll() was applied

  // fault injection
  bool failAllReads = false, failAllWrites = false;
  std::string failReadKey, failWriteKey;        // exact "ns/key"; empty = none
  int failWriteAfter = -1;                      // every write fails once `writes` reaches this value (-1 = never)
  bool lieOnWrite = false;                      // setBlob reports OK but stores nothing
  bool corruptOnWrite = false;                  // setBlob reports OK but flips bit 0 of the first byte stored

  // power loss in the middle of write number `cutAt` (0-based, counted from armPowerLoss). OLD: the old value stays; NEW: the new
  // value lands but the call reports ERROR (commit lost the race); TORN: first half new, rest old. Every later write fails until
  // restorePower() (= the next boot).
  enum class Cut : uint8_t { OLD, NEW, TORN };
  void armPowerLoss(long atWrite, Cut mode) { cutAt_ = atWrite; mode_ = mode; cutCount_ = 0; dead_ = false; }
  void restorePower() { cutAt_ = -1; dead_ = false; }
  bool dead() const { return dead_; }

  // Emulates nvs_flash_init_partition(): initError makes begin() fail like the IDF does (ESP_ERR_NVS_NO_FREE_PAGES / NEW_VERSION_FOUND). A failed
  // begin() leaves the data UNTOUCHED (our firmware never answers with an erase) and the backend not ready: every read/write is an ERROR.
  enum class InitError : uint8_t { NONE, NO_FREE_PAGES, NEW_VERSION_FOUND };
  InitError initError = InitError::NONE;
  bool begin() { ready_ = initError == InitError::NONE; return ready_; }
  // What arduino-esp32 initArduino() does to the DEFAULT partition on those errors (it erases it). Only meaningful on a backend labelled "nvs".
  void arduinoInitErase() { if (initError != InitError::NONE) { kv.clear(); erasedByCore++; } }

  // Emulates "somebody (the Arduino core, a wipe tool) erased the partition": everything is gone, nothing is re-created.
  void eraseAll() { kv.clear(); erasedByCore++; }

  const char* partition() const override { return label.c_str(); }
  static std::string K(const char* ns, const char* key) { return std::string(ns) + "/" + key; }
  bool has(const char* ns, const char* key) const { return kv.count(K(ns, key)) != 0; }

  qcfw::NvsResult getBlob(const char* ns, const char* key, uint8_t* buf, size_t cap, size_t* len) override {
    const std::string k = K(ns, key);
    if (!ready_) return qcfw::NvsResult::ERROR;
    if (failAllReads || (!failReadKey.empty() && failReadKey == k)) return qcfw::NvsResult::ERROR;
    auto it = kv.find(k);
    if (it == kv.end()) return qcfw::NvsResult::NOT_FOUND;
    if (it->second.size() > cap) return qcfw::NvsResult::ERROR;
    if (!it->second.empty()) memcpy(buf, it->second.data(), it->second.size());
    *len = it->second.size();
    reads++;
    return qcfw::NvsResult::OK;
  }
  qcfw::NvsResult setBlob(const char* ns, const char* key, const uint8_t* buf, size_t len) override {
    const std::string k = K(ns, key);
    if (!ready_) return qcfw::NvsResult::ERROR;
    if (dead_) return qcfw::NvsResult::ERROR;
    if (failAllWrites || (!failWriteKey.empty() && failWriteKey == k) || (failWriteAfter >= 0 && writes >= failWriteAfter)) return qcfw::NvsResult::ERROR;
    std::vector<uint8_t> nv(buf, buf + len);
    if (cutAt_ >= 0 && cutCount_++ == cutAt_) {
      dead_ = true;
      if (mode_ == Cut::NEW) kv[k] = nv;
      else if (mode_ == Cut::TORN) {
        std::vector<uint8_t> t = nv; auto it = kv.find(k);
        for (size_t i = len / 2; i < len; i++) t[i] = (it != kv.end() && i < it->second.size()) ? it->second[i] : 0xFF;
        kv[k] = t;
      }
      return qcfw::NvsResult::ERROR;
    }
    if (lieOnWrite) return qcfw::NvsResult::OK;
    if (corruptOnWrite && !nv.empty()) nv[0] ^= 1;
    kv[k] = nv; writes++; writeCounts[k]++;
    return qcfw::NvsResult::OK;
  }

 private:
  bool ready_ = true;
  long cutAt_ = -1, cutCount_ = 0; Cut mode_ = Cut::OLD; bool dead_ = false;
};
