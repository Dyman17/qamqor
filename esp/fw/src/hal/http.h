// HAL: HTTPS client of the base (implemented from phase P4). Portable declarations only.
#pragma once
#include <stddef.h>
#include <stdint.h>
namespace qcfw {
enum class HttpMethod : uint8_t { GET, POST };
struct HttpRequest {
  HttpMethod method = HttpMethod::GET;
  const char* path = nullptr;          // path + query; the host and the pinned roots belong to the implementation
  const char* bearer = nullptr;        // Authorization: Bearer ... (never logged)
  const char* ifNoneMatch = nullptr;
  const uint8_t* body = nullptr;
  size_t bodyLen = 0;
  uint32_t timeoutMs = 10000;
};
struct HttpResponse {
  int status = 0;                      // 0 = no response (network error / timeout / TLS failure)
  uint32_t retryAfterSec = 0;
  uint8_t* body = nullptr;
  size_t bodyCap = 0;
  size_t bodyLen = 0;
};
enum class HttpResult : uint8_t { OK, NETWORK, TLS, TIMEOUT, TOO_LARGE };
class IHttp {
 public:
  virtual ~IHttp() {}
  virtual HttpResult request(const HttpRequest& req, HttpResponse* resp) = 0;
};
class INet {
 public:
  virtual ~INet() {}
  virtual bool wifiUp() = 0;
  virtual bool timeSynced() = 0;
  virtual int8_t rssi() = 0;
};
}  // namespace qcfw
