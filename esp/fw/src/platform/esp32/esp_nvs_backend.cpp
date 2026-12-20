#include "esp_nvs_backend.h"
#include "nvs.h"
#include "nvs_flash.h"
namespace qcfw {

bool EspNvsBackend::begin() {
  // No nvs_flash_erase_partition / nvs_flash_erase here or anywhere: see hal/nvs_backend.h and tests/check-no-autoerase.mjs.
  ready_ = nvs_flash_init_partition(kQcPartition) == ESP_OK;
  return ready_;
}

NvsResult EspNvsBackend::getBlob(const char* ns, const char* key, uint8_t* buf, size_t cap, size_t* len) {
  if (!ready_ || !ns || !key || !buf || !len) return NvsResult::ERROR;
  nvs_handle_t h;
  esp_err_t e = nvs_open_from_partition(kQcPartition, ns, NVS_READONLY, &h);
  if (e == ESP_ERR_NVS_NOT_FOUND) return NvsResult::NOT_FOUND;   // namespace never created
  if (e != ESP_OK) return NvsResult::ERROR;
  size_t n = 0;
  e = nvs_get_blob(h, key, nullptr, &n);                          // size query
  NvsResult r = NvsResult::ERROR;
  if (e == ESP_ERR_NVS_NOT_FOUND) r = NvsResult::NOT_FOUND;
  else if (e == ESP_OK && n <= cap) {
    size_t m = cap;
    if (nvs_get_blob(h, key, buf, &m) == ESP_OK && m == n) { *len = m; r = NvsResult::OK; }
  }
  nvs_close(h);
  return r;
}

NvsResult EspNvsBackend::setBlob(const char* ns, const char* key, const uint8_t* buf, size_t len) {
  if (!ready_ || !ns || !key || (!buf && len)) return NvsResult::ERROR;
  nvs_handle_t h;
  if (nvs_open_from_partition(kQcPartition, ns, NVS_READWRITE, &h) != ESP_OK) return NvsResult::ERROR;
  bool ok = nvs_set_blob(h, key, buf, len) == ESP_OK && nvs_commit(h) == ESP_OK;
  nvs_close(h);
  return ok ? NvsResult::OK : NvsResult::ERROR;
}

}  // namespace qcfw
