#include "aead_mbedtls.h"
#include "mbedtls/ccm.h"
namespace qcfw {
namespace {
void wipe(void* p, size_t n) { volatile uint8_t* v = (volatile uint8_t*)p; for (size_t i = 0; i < n; i++) v[i] = 0; }
}  // namespace

bool MbedtlsAead::setKey(const uint8_t key[kKeyLen]) {
  if (!key) return false;
  memcpy(key_, key, kKeyLen);
  keySet_ = true;
  return true;
}

void MbedtlsAead::clearKey() { wipe(key_, sizeof key_); keySet_ = false; }

// Every "return false" path zeroes the output buffers (ct, tag / pt) that the caller handed in, so no stale or unauthenticated bytes leave.
bool MbedtlsAead::seal(const uint8_t nonce[qc::kNonceLen], const uint8_t* aad, size_t aadLen, const uint8_t* pt, size_t ptLen,
                       uint8_t* ct, uint8_t tag[qc::kMicLen]) {
  bool ok = keySet_ && nonce && tag && (ct || !ptLen) && (pt || !ptLen) && (aad || !aadLen);
  if (ok) {
    mbedtls_ccm_context ctx;
    mbedtls_ccm_init(&ctx);
    ok = mbedtls_ccm_setkey(&ctx, MBEDTLS_CIPHER_ID_AES, key_, 128) == 0 &&
         mbedtls_ccm_encrypt_and_tag(&ctx, ptLen, nonce, qc::kNonceLen, aad, aadLen, pt, ct, tag, qc::kMicLen) == 0;
    mbedtls_ccm_free(&ctx);
  }
  if (!ok) { if (ct && ptLen) wipe(ct, ptLen); if (tag) wipe(tag, qc::kMicLen); }
  return ok;
}

bool MbedtlsAead::open(const uint8_t nonce[qc::kNonceLen], const uint8_t* aad, size_t aadLen, const uint8_t* ct, size_t ctLen,
                       const uint8_t tag[qc::kMicLen], uint8_t* pt) {
  bool ok = keySet_ && nonce && tag && (ct || !ctLen) && (pt || !ctLen) && (aad || !aadLen);
  if (ok) {
    mbedtls_ccm_context ctx;
    mbedtls_ccm_init(&ctx);
    ok = mbedtls_ccm_setkey(&ctx, MBEDTLS_CIPHER_ID_AES, key_, 128) == 0 &&
         mbedtls_ccm_auth_decrypt(&ctx, ctLen, nonce, qc::kNonceLen, aad, aadLen, ct, pt, tag, qc::kMicLen) == 0;
    mbedtls_ccm_free(&ctx);
  }
  if (!ok && pt && ctLen) wipe(pt, ctLen);   // never hand out unauthenticated plaintext
  return ok;
}

}  // namespace qcfw
