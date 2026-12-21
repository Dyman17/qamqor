// HTTPS client of the base (IHttp) on the Arduino-ESP32 HTTPClient + WiFiClientSecure (both part of the framework, no new library).
// Compile-only in this batch: not run against a server. Fail-closed TLS: it NEVER calls setInsecure(); without pinned roots every https
// request ends in HttpResult::TLS. The origin comes from server_origin.h (a build-time constant), paths come from the caller as constants.
#pragma once
#include "hal/http.h"

namespace qcfw {
class EspHttp : public IHttp {
 public:
  HttpResult request(const HttpRequest& req, HttpResponse* resp) override;
};
}  // namespace qcfw
