// TEST-ONLY host shim of the mbedTLS 2.28 CCM API used by platform/esp32/aead_mbedtls.cpp, so that the SAME adapter source
// compiles and runs on the PC. Never part of the firmware: the board uses the real mbedTLS from the ESP32 Arduino core.
// Backed by a small software AES-128-CCM (tests/shim/host_ccm.cpp), which is itself checked against FIPS-197, RFC 3610 and the
// Node (node:crypto) known-answer vectors. NOT constant time, NOT for any use outside tests.
#pragma once
#include <stddef.h>
#ifdef __cplusplus
extern "C" {
#endif
typedef enum { MBEDTLS_CIPHER_ID_NONE = 0, MBEDTLS_CIPHER_ID_NULL, MBEDTLS_CIPHER_ID_AES } mbedtls_cipher_id_t;
typedef struct { unsigned char rk[176]; int keyed; } mbedtls_ccm_context;
void mbedtls_ccm_init(mbedtls_ccm_context* ctx);
int mbedtls_ccm_setkey(mbedtls_ccm_context* ctx, mbedtls_cipher_id_t cipher, const unsigned char* key, unsigned int keybits);
void mbedtls_ccm_free(mbedtls_ccm_context* ctx);
int mbedtls_ccm_encrypt_and_tag(mbedtls_ccm_context* ctx, size_t length, const unsigned char* iv, size_t iv_len,
                                const unsigned char* add, size_t add_len, const unsigned char* input, unsigned char* output,
                                unsigned char* tag, size_t tag_len);
int mbedtls_ccm_auth_decrypt(mbedtls_ccm_context* ctx, size_t length, const unsigned char* iv, size_t iv_len,
                             const unsigned char* add, size_t add_len, const unsigned char* input, unsigned char* output,
                             const unsigned char* tag, size_t tag_len);
/* test hook: raw AES-128 block encrypt with the context key (for the FIPS-197 check) */
void qc_shim_aes_encrypt_block(const mbedtls_ccm_context* ctx, const unsigned char in[16], unsigned char out[16]);
#ifdef __cplusplus
}
#endif
