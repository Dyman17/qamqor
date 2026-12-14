// Abstract AEAD (AES-128-CCM, 13-byte nonce, 8-byte tag). NO cipher is implemented here:
// the firmware must plug a vetted library behind this interface. The only implementation in the
// repository is the INSECURE test double under tests/.
#pragma once
#include "qc_common.h"
namespace qc {

constexpr size_t kNonceLen = 13;
constexpr size_t kMicLen = 8;

class Aead {
 public:
  virtual ~Aead() {}
  // ct has ptLen bytes; tag 8 bytes. Returns false on internal failure.
  virtual bool seal(const uint8_t nonce[kNonceLen], const uint8_t* aad, size_t aadLen,
                    const uint8_t* pt, size_t ptLen, uint8_t* ct, uint8_t tag[kMicLen]) = 0;
  // Returns false when the MIC does not verify (pt contents then unspecified, caller must discard).
  virtual bool open(const uint8_t nonce[kNonceLen], const uint8_t* aad, size_t aadLen,
                    const uint8_t* ct, size_t ctLen, const uint8_t tag[kMicLen], uint8_t* pt) = 0;
};

// nonce = senderId[4] || senderBootId[4] || txSeq[2] || direction[1] || 0 || 0   (all LE)
inline void buildNonce(uint8_t out[kNonceLen], uint32_t senderId, uint32_t bootId, uint16_t txSeq, uint8_t direction) {
  putU32(out, senderId); putU32(out + 4, bootId); putU16(out + 8, txSeq);
  out[10] = direction; out[11] = 0; out[12] = 0;
}

}  // namespace qc
