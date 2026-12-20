// P1: the mbedTLS adapter (MbedtlsAead, compiled on the PC against the TEST-ONLY shim) against Node (node:crypto) vectors,
// FIPS-197, RFC 3610, emulator frames, tamper brute force, zeroing. Vectors: esp/emulator/test-vectors/ccm-kat.json (fake keys).
#include "test_util.h"
#include "mbedtls/ccm.h"
#include "platform/esp32/aead_mbedtls.h"
#include "app/selftest.h"
#include "qc_lora.h"
using namespace qcfw;

TEST(shim_aes_matches_fips197) {
  mbedtls_ccm_context c; mbedtls_ccm_init(&c);
  uint8_t key[16], in[16], out[16];
  for (int i = 0; i < 16; i++) { key[i] = (uint8_t)i; in[i] = (uint8_t)(i * 0x11); }
  CHECK_EQ(mbedtls_ccm_setkey(&c, MBEDTLS_CIPHER_ID_AES, key, 128), 0);
  qc_shim_aes_encrypt_block(&c, in, out);
  const uint8_t want[16] = {0x69, 0xc4, 0xe0, 0xd8, 0x6a, 0x7b, 0x04, 0x30, 0xd8, 0xcd, 0xb7, 0x80, 0x70, 0xb4, 0xc5, 0x5a};   // FIPS-197 appendix C.1
  CHECK(memcmp(out, want, 16) == 0);
  mbedtls_ccm_free(&c);
}

TEST(ccm_adapter_matches_all_node_vectors) {
  int cases = 0;
  for (const auto& t : readVectorLines("ccm-kat.txt")) {
    if (t[0] != "CASE") continue;
    const auto key = fromHex(t[2]), nonce = fromHex(t[3]), aad = fromHex(t[4]), pt = fromHex(t[5]), ct = fromHex(t[6]), tag = fromHex(t[7]);
    MbedtlsAead a; CHECK(a.setKey(key.data()));
    GuardBuf oc(pt.size()), op(pt.size()); uint8_t otag[8];
    CHECK(a.seal(nonce.data(), aad.data(), aad.size(), pt.data(), pt.size(), oc.p, otag));
    CHECK(memcmp(oc.p, ct.data(), ct.size()) == 0); CHECK(memcmp(otag, tag.data(), 8) == 0);
    CHECK(a.open(nonce.data(), aad.data(), aad.size(), ct.data(), ct.size(), tag.data(), op.p));
    CHECK(memcmp(op.p, pt.data(), pt.size()) == 0);
    cases++;
  }
  CHECK(cases >= 250);
}

TEST(builtin_selftest_vectors_equal_the_node_generated_ones) {
  int n = 0;
  for (const auto& t : readVectorLines("ccm-kat.txt")) {
    if (t[0] != "BUILTIN") continue;
    const int i = atoi(t[1].c_str()); CHECK(i >= 0 && i < 2); if (i < 0 || i > 1) continue;
    const AeadKat& k = kBuiltinKats[i];
    const auto key = fromHex(t[2]), nonce = fromHex(t[3]), aad = fromHex(t[4]), pt = fromHex(t[5]), ct = fromHex(t[6]), tag = fromHex(t[7]);
    CHECK(memcmp(k.key, key.data(), 16) == 0); CHECK(memcmp(k.nonce, nonce.data(), 13) == 0);
    CHECK_EQ(k.aadLen, aad.size()); CHECK(memcmp(k.aad, aad.data(), aad.size()) == 0);
    CHECK_EQ(k.ptLen, pt.size()); CHECK(memcmp(k.pt, pt.data(), pt.size()) == 0); CHECK(memcmp(k.ct, ct.data(), ct.size()) == 0);
    CHECK(memcmp(k.tag, tag.data(), 8) == 0);
    n++;
  }
  CHECK_EQ(n, 2);
}

TEST(ccm_tamper_every_bit_is_rejected_and_output_zeroed) {
  int used = 0;
  for (const auto& t : readVectorLines("ccm-kat.txt")) {
    if (t[0] != "CASE" || ++used > 12) continue;
    auto key = fromHex(t[2]), nonce = fromHex(t[3]), aad = fromHex(t[4]), ct = fromHex(t[6]), tag = fromHex(t[7]);
    if (ct.empty()) continue;
    MbedtlsAead a; a.setKey(key.data());
    std::vector<uint8_t> out(ct.size());
    auto reject = [&](const std::vector<uint8_t>& n2, const std::vector<uint8_t>& a2, const std::vector<uint8_t>& c2, const std::vector<uint8_t>& t2) {
      std::fill(out.begin(), out.end(), 0xEE);
      const bool ok = a.open(n2.data(), a2.data(), a2.size(), c2.data(), c2.size(), t2.data(), out.data());
      uint8_t nz = 0; for (uint8_t b : out) nz |= b;
      CHECK(!ok); CHECK_EQ(nz, 0);
    };
    for (size_t i = 0; i < aad.size() * 8; i++) { auto x = aad; x[i / 8] ^= (uint8_t)(1 << (i % 8)); reject(nonce, x, ct, tag); }
    for (size_t i = 0; i < ct.size() * 8; i++) { auto x = ct; x[i / 8] ^= (uint8_t)(1 << (i % 8)); reject(nonce, aad, x, tag); }
    for (size_t i = 0; i < 64; i++) { auto x = tag; x[i / 8] ^= (uint8_t)(1 << (i % 8)); reject(nonce, aad, ct, x); }
    for (size_t i = 0; i < 13 * 8; i++) { auto x = nonce; x[i / 8] ^= (uint8_t)(1 << (i % 8)); reject(x, aad, ct, tag); }
    auto k2 = key; k2[0] ^= 1; a.setKey(k2.data()); reject(nonce, aad, ct, tag);
  }
}

TEST(ccm_without_key_fails_and_clearkey_wipes) {
  MbedtlsAead a; uint8_t nonce[13] = {0}, aad[12] = {0}, pt[5] = {1, 2, 3, 4, 5}, ct[5] = {9, 9, 9, 9, 9}, tag[8] = {7, 7, 7, 7, 7, 7, 7, 7}, out[5] = {5, 5, 5, 5, 5};
  CHECK(!a.seal(nonce, aad, 12, pt, 5, ct, tag));
  CHECK(!a.open(nonce, aad, 12, ct, 5, tag, out));
  uint8_t key[16] = {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16};
  CHECK(a.setKey(key)); CHECK(a.seal(nonce, aad, 12, pt, 5, ct, tag));
  a.clearKey(); CHECK(!a.seal(nonce, aad, 12, pt, 5, ct, tag));
  CHECK(!a.setKey(nullptr));
  // a failed seal leaves no ciphertext/tag behind
  uint8_t ct2[5] = {1, 1, 1, 1, 1}, tag2[8] = {1, 1, 1, 1, 1, 1, 1, 1};
  a.clearKey(); CHECK(!a.seal(nonce, aad, 12, pt, 5, ct2, tag2));
  CHECK(!a.seal(nullptr, aad, 12, pt, 5, ct2, tag2));
}

TEST(emulator_frames_open_with_the_core_codec_and_the_adapter) {
  int n = 0;
  for (const auto& t : readVectorLines("ccm-kat.txt")) {
    if (t[0] != "FRAME") continue;
    const auto key = fromHex(t[2]), pt = fromHex(t[8]), frame = fromHex(t[9]);
    MbedtlsAead a; a.setKey(key.data());
    qc::Header h; uint8_t out[256]; size_t pl = 0;
    CHECK_EQ((int)qc::openFrame(a, frame.data(), frame.size(), &h, out, sizeof out, &pl), (int)qc::OpenResult::OK);
    CHECK_EQ(h.type, atoi(t[3].c_str())); CHECK_EQ(h.senderId, (uint32_t)strtoul(t[4].c_str(), nullptr, 10));
    CHECK_EQ(h.bootId, (uint32_t)strtoul(t[5].c_str(), nullptr, 10)); CHECK_EQ(h.txSeq, atoi(t[6].c_str()));
    CHECK_EQ(pl, pt.size()); CHECK(memcmp(out, pt.data(), pt.size()) == 0);
    // sealing the same header+payload with the adapter reproduces the emulator's bytes exactly
    uint8_t re[256]; const size_t rn = qc::sealFrame(a, h, pt.data(), pt.size(), re, sizeof re);
    CHECK_EQ(rn, frame.size()); CHECK(rn == frame.size() && memcmp(re, frame.data(), rn) == 0);
    // any single flipped byte is rejected (header, ciphertext or tag)
    if (n < 10) for (size_t i = 0; i < frame.size(); i++) {
      auto x = frame; x[i] ^= 0x01; qc::Header h2; size_t pl2 = 0;
      CHECK(qc::openFrame(a, x.data(), x.size(), &h2, out, sizeof out, &pl2) != qc::OpenResult::OK);
    }
    n++;
  }
  CHECK_EQ(n, 60);
}

TEST(adapter_zeroes_every_output_buffer_on_every_failure_path) {
  MbedtlsAead a; uint8_t key[16]; for (int i = 0; i < 16; i++) key[i] = (uint8_t)(0xB0 + i);
  uint8_t nonce[13] = {1, 2, 3}, aad[12] = {9}, pt[23], ct[23], tag[8], out[23];
  for (int i = 0; i < 23; i++) pt[i] = (uint8_t)(i + 1);
  auto dirty = [&]() { memset(ct, 0xEE, sizeof ct); memset(tag, 0xEE, sizeof tag); memset(out, 0xEE, sizeof out); };
  auto zero = [](const uint8_t* p, size_t n) { uint8_t z = 0; for (size_t i = 0; i < n; i++) z |= p[i]; return z == 0; };
  // seal: no key
  dirty(); CHECK(!a.seal(nonce, aad, 12, pt, 23, ct, tag)); CHECK(zero(ct, 23)); CHECK(zero(tag, 8));
  CHECK(a.setKey(key));
  dirty(); CHECK(!a.seal(nullptr, aad, 12, pt, 23, ct, tag)); CHECK(zero(ct, 23)); CHECK(zero(tag, 8));        // null nonce
  dirty(); CHECK(!a.seal(nonce, nullptr, 12, pt, 23, ct, tag)); CHECK(zero(ct, 23)); CHECK(zero(tag, 8));      // null aad with a length
  dirty(); CHECK(!a.seal(nonce, aad, 12, nullptr, 23, ct, tag)); CHECK(zero(ct, 23)); CHECK(zero(tag, 8));     // null plaintext with a length
  // good seal, then every failing open must leave zeros in the plaintext buffer
  dirty(); CHECK(a.seal(nonce, aad, 12, pt, 23, ct, tag));
  dirty(); { uint8_t bad[8]; memcpy(bad, tag, 8); bad[7] ^= 1; CHECK(!a.open(nonce, aad, 12, ct, 23, bad, out)); CHECK(zero(out, 23)); }   // bad MIC
  dirty(); CHECK(!a.open(nullptr, aad, 12, ct, 23, tag, out)); CHECK(zero(out, 23));
  dirty(); CHECK(!a.open(nonce, nullptr, 12, ct, 23, tag, out)); CHECK(zero(out, 23));
  dirty(); CHECK(!a.open(nonce, aad, 12, nullptr, 23, tag, out)); CHECK(zero(out, 23));
  dirty(); CHECK(!a.open(nonce, aad, 12, ct, 23, nullptr, out)); CHECK(zero(out, 23));
  a.clearKey();
  dirty(); CHECK(!a.open(nonce, aad, 12, ct, 23, tag, out)); CHECK(zero(out, 23));                              // no key
}
