// CRC-32/ISO-HDLC (reflected 0xEDB88320, init/xorout 0xFFFFFFFF). check("123456789") = 0xCBF43926.
#pragma once
#include "qc_common.h"
namespace qc {
uint32_t crc32(const uint8_t* data, size_t len);
}
