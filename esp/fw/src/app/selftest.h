// AES-CCM known-answer self-test, run on EVERY boot before the radio is allowed (plan 3.2, 5.1). Portable.
// A mismatch means: radio off (the link is never init()ed, see collar_boot.h). The vectors are FAKE test patterns.
#pragma once
#include "hal/aead.h"
namespace qcfw {

struct AeadKat {
  uint8_t key[16];
  uint8_t nonce[13];
  uint8_t aadLen;       // <= 16
  uint8_t aad[16];
  uint8_t ptLen;        // <= 32
  uint8_t pt[32];
  uint8_t ct[32];
  uint8_t tag[8];
};

// Built-in vectors: [0] RFC 3610 section 8 packet vector 1, [1] a Qamqor-shaped frame (nonce layout of qc::buildNonce, 12-byte AAD).
// Generated from node:crypto by esp/emulator/tools/gen-ccm-vectors.mjs (section "builtin"); a host test compares them.
extern const AeadKat kBuiltinKats[2];

// seal must reproduce ct+tag, open must return pt, a flipped tag bit must be rejected. Leaves the aead with NO key.
bool aeadSelfTest(IKeyedAead& aead, const AeadKat* kats, size_t count);
inline bool aeadSelfTest(IKeyedAead& aead) { return aeadSelfTest(aead, kBuiltinKats, 2); }

}  // namespace qcfw
