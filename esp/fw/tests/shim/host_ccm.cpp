// TEST-ONLY software AES-128 + CCM (RFC 3610) behind the mbedTLS ccm.h API. See shim/mbedtls/ccm.h.
#include "mbedtls/ccm.h"
#include <string.h>

namespace {
unsigned char g_sbox[256];
bool g_init = false;
unsigned char xt(unsigned char x) { return (unsigned char)((x << 1) ^ ((x & 0x80) ? 0x1b : 0)); }
unsigned char mul(unsigned char a, unsigned char b) { unsigned char r = 0; while (b) { if (b & 1) r ^= a; a = xt(a); b >>= 1; } return r; }
void initSbox() {
  if (g_init) return;
  for (int x = 0; x < 256; x++) {
    unsigned char inv = 0;
    if (x) for (int y = 1; y < 256; y++) if (mul((unsigned char)x, (unsigned char)y) == 1) { inv = (unsigned char)y; break; }
    unsigned char s = inv, r = inv;
    for (int i = 0; i < 4; i++) { r = (unsigned char)((r << 1) | (r >> 7)); s ^= r; }
    g_sbox[x] = s ^ 0x63;
  }
  g_init = true;
}
void expand(const unsigned char* key, unsigned char* rk) {
  memcpy(rk, key, 16);
  unsigned char rcon = 1;
  for (int i = 16; i < 176; i += 4) {
    unsigned char t[4]; memcpy(t, rk + i - 4, 4);
    if (i % 16 == 0) {
      unsigned char u = t[0]; t[0] = (unsigned char)(g_sbox[t[1]] ^ rcon); t[1] = g_sbox[t[2]]; t[2] = g_sbox[t[3]]; t[3] = g_sbox[u];
      rcon = xt(rcon);
    }
    for (int j = 0; j < 4; j++) rk[i + j] = (unsigned char)(rk[i - 16 + j] ^ t[j]);
  }
}
void encBlock(const unsigned char* rk, const unsigned char* in, unsigned char* out) {
  unsigned char s[16];
  for (int i = 0; i < 16; i++) s[i] = (unsigned char)(in[i] ^ rk[i]);
  for (int round = 1; round <= 10; round++) {
    unsigned char t[16];
    for (int i = 0; i < 16; i++) t[i] = g_sbox[s[i]];
    // ShiftRows (column-major state)
    unsigned char u[16];
    for (int c = 0; c < 4; c++) for (int r = 0; r < 4; r++) u[c * 4 + r] = t[((c + r) % 4) * 4 + r];
    if (round < 10) {
      for (int c = 0; c < 4; c++) {
        const unsigned char* a = u + c * 4;
        t[c * 4 + 0] = (unsigned char)(xt(a[0]) ^ (xt(a[1]) ^ a[1]) ^ a[2] ^ a[3]);
        t[c * 4 + 1] = (unsigned char)(a[0] ^ xt(a[1]) ^ (xt(a[2]) ^ a[2]) ^ a[3]);
        t[c * 4 + 2] = (unsigned char)(a[0] ^ a[1] ^ xt(a[2]) ^ (xt(a[3]) ^ a[3]));
        t[c * 4 + 3] = (unsigned char)((xt(a[0]) ^ a[0]) ^ a[1] ^ a[2] ^ xt(a[3]));
      }
      memcpy(u, t, 16);
    }
    for (int i = 0; i < 16; i++) s[i] = (unsigned char)(u[i] ^ rk[round * 16 + i]);
  }
  memcpy(out, s, 16);
}

// CCM core. L = 15 - ivLen. Returns 0 on success.
int ccmCrypt(const unsigned char* rk, bool encrypt, size_t length, const unsigned char* iv, size_t ivLen, const unsigned char* add,
             size_t addLen, const unsigned char* in, unsigned char* out, unsigned char* tag, size_t tagLen) {
  if (tagLen < 4 || tagLen > 16 || (tagLen & 1)) return -1;
  if (ivLen < 7 || ivLen > 13) return -1;
  const size_t L = 15 - ivLen;
  if (L < 8 && length >> (8 * L)) return -1;
  if (addLen >= 0xFF00) return -1;
  unsigned char b[16], x[16], ctr[16], ks[16];
  // CTR block A_i
  memset(ctr, 0, 16); ctr[0] = (unsigned char)(L - 1); memcpy(ctr + 1, iv, ivLen);
  // 1) MAC over plaintext: for decrypt, plaintext is produced first by CTR.
  // CTR keystream first (counter 1..) into out (decrypt) or compute later (encrypt)
  unsigned char s0[16];
  { unsigned char a0[16]; memcpy(a0, ctr, 16); encBlock(rk, a0, s0); }
  if (!encrypt) {
    for (size_t off = 0, i = 1; off < length; off += 16, i++) {
      unsigned char a[16]; memcpy(a, ctr, 16);
      for (size_t k = 0; k < L; k++) a[15 - k] = (unsigned char)(i >> (8 * k));
      encBlock(rk, a, ks);
      for (size_t j = 0; j < 16 && off + j < length; j++) out[off + j] = (unsigned char)(in[off + j] ^ ks[j]);
    }
  }
  const unsigned char* pt = encrypt ? in : out;
  // CBC-MAC
  memset(b, 0, 16);
  b[0] = (unsigned char)((addLen ? 0x40 : 0) | (((tagLen - 2) / 2) << 3) | (L - 1));
  memcpy(b + 1, iv, ivLen);
  for (size_t k = 0; k < L; k++) b[15 - k] = (unsigned char)(length >> (8 * k));
  encBlock(rk, b, x);
  if (addLen) {
    unsigned char blk[16]; size_t pos = 0;
    memset(blk, 0, 16); blk[0] = (unsigned char)(addLen >> 8); blk[1] = (unsigned char)addLen; size_t fill = 2;
    while (pos < addLen || fill) {
      while (fill < 16 && pos < addLen) blk[fill++] = add[pos++];
      for (int i = 0; i < 16; i++) x[i] ^= (i < (int)fill) ? blk[i] : 0;
      encBlock(rk, x, x);
      memset(blk, 0, 16); fill = 0;
      if (pos >= addLen) break;
    }
  }
  for (size_t off = 0; off < length; off += 16) {
    for (size_t j = 0; j < 16; j++) x[j] ^= (off + j < length) ? pt[off + j] : 0;
    encBlock(rk, x, x);
  }
  unsigned char t[16];
  for (size_t i = 0; i < tagLen; i++) t[i] = (unsigned char)(x[i] ^ s0[i]);
  if (encrypt) {
    for (size_t off = 0, i = 1; off < length; off += 16, i++) {
      unsigned char a[16]; memcpy(a, ctr, 16);
      for (size_t k = 0; k < L; k++) a[15 - k] = (unsigned char)(i >> (8 * k));
      encBlock(rk, a, ks);
      for (size_t j = 0; j < 16 && off + j < length; j++) out[off + j] = (unsigned char)(in[off + j] ^ ks[j]);
    }
    memcpy(tag, t, tagLen);
    return 0;
  }
  unsigned char diff = 0;
  for (size_t i = 0; i < tagLen; i++) diff |= (unsigned char)(t[i] ^ tag[i]);
  if (diff) { if (length) memset(out, 0, length); return -0x000F; }   // like MBEDTLS_ERR_CCM_AUTH_FAILED: output zeroised
  return 0;
}
}  // namespace

extern "C" {
void mbedtls_ccm_init(mbedtls_ccm_context* ctx) { memset(ctx, 0, sizeof *ctx); }
void mbedtls_ccm_free(mbedtls_ccm_context* ctx) { volatile unsigned char* p = ctx->rk; for (size_t i = 0; i < sizeof ctx->rk; i++) p[i] = 0; ctx->keyed = 0; }
int mbedtls_ccm_setkey(mbedtls_ccm_context* ctx, mbedtls_cipher_id_t cipher, const unsigned char* key, unsigned int keybits) {
  if (cipher != MBEDTLS_CIPHER_ID_AES || keybits != 128 || !key) return -1;
  initSbox(); expand(key, ctx->rk); ctx->keyed = 1; return 0;
}
int mbedtls_ccm_encrypt_and_tag(mbedtls_ccm_context* ctx, size_t length, const unsigned char* iv, size_t iv_len, const unsigned char* add,
                                size_t add_len, const unsigned char* input, unsigned char* output, unsigned char* tag, size_t tag_len) {
  if (!ctx->keyed) return -1;
  return ccmCrypt(ctx->rk, true, length, iv, iv_len, add, add_len, input, output, tag, tag_len);
}
int mbedtls_ccm_auth_decrypt(mbedtls_ccm_context* ctx, size_t length, const unsigned char* iv, size_t iv_len, const unsigned char* add,
                             size_t add_len, const unsigned char* input, unsigned char* output, const unsigned char* tag, size_t tag_len) {
  if (!ctx->keyed) return -1;
  return ccmCrypt(ctx->rk, false, length, iv, iv_len, add, add_len, input, output, const_cast<unsigned char*>(tag), tag_len);
}
void qc_shim_aes_encrypt_block(const mbedtls_ccm_context* ctx, const unsigned char in[16], unsigned char out[16]) { encBlock(ctx->rk, in, out); }
}
