#include "wifi_net.h"
#include <Arduino.h>
#include <WiFi.h>
#include <time.h>
#include <sys/time.h>

namespace qcfw {

void EspNet::begin(const char* ssid, const char* password) {
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(ssid, password);
}

bool EspNet::wifiUp() {
  const bool up = WiFi.status() == WL_CONNECTED;
  if (up && !sntpStarted_) { configTime(0, 0, "pool.ntp.org", "time.google.com"); sntpStarted_ = true; }
  return up;
}

uint64_t EspNet::utcMs() const {
  struct timeval tv; if (gettimeofday(&tv, nullptr) != 0) return 0;
  const uint64_t s = (uint64_t)tv.tv_sec;
  return s > buildUtcSec_ ? s * 1000u + (uint64_t)(tv.tv_usec / 1000) : 0;
}

bool EspNet::timeSynced() { return sntpStarted_ && utcMs() != 0; }
int8_t EspNet::rssi() { return (int8_t)WiFi.RSSI(); }

}  // namespace qcfw
