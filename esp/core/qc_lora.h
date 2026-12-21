// LoRa P2P v1 codec per docs/architecture/lora-protocol.md (draft). Little-endian by explicit byte ops.
// Status: host-tested only; not tested on hardware. Wire contract is a proposal, not verified.
#pragma once
#include "qc_aead.h"
#include "qc_crc32.h"
#include "qc_geofence.h"

namespace qc {

constexpr uint8_t kProtoVersion = 1;
constexpr size_t kHeaderLen = 12;
constexpr size_t kMaxFrame = 255;
constexpr size_t kFragData = 229;
constexpr size_t kMaxFragments = 3;
constexpr size_t kBlobFixed = 12;
constexpr size_t kMaxBlob = kBlobFixed + 8 * kMaxVertices;  // 524

enum class MsgType : uint8_t {
  TELEMETRY = 0x01, CMD_ACK = 0x02, CONFIG_BEGIN = 0x10, CONFIG_FRAGMENT = 0x11, CONFIG_COMMIT = 0x12,
  CONFIG_ACK = 0x13, CONFIG_PROGRESS = 0x14, CONFIG_CLEAR = 0x15, COMMAND = 0x20, STATUS = 0x21
};
// 0 collar->base, 1 base->collar, 0xFF unknown type
uint8_t directionOf(uint8_t type);

enum CmdAckStatus : uint8_t { CMD_APPLIED = 0, CMD_REJ_ARGUMENT = 1, CMD_REJ_UNKNOWN = 2, CMD_REJ_EXPIRED = 3 };  // values chosen here (spec leaves open)
enum CfgAckStatus : uint8_t { CFG_APPLIED = 0, CFG_REJ_CRC = 1, CFG_REJ_LENGTH = 2, CFG_REJ_GEOMETRY = 3, CFG_REJ_VERSION = 4 };
enum : uint8_t { CMD_SET_POLL_SECONDS = 1 };
enum : uint8_t { PROG_IDLE = 0, PROG_RECEIVING = 1 };
enum : uint8_t { POLICY_SIGNALS_ENABLED = 1, POLICY_MANUAL_MODE = 2 };  // blob policyFlags; other bits reserved (must be 0)

struct Header { uint8_t version = kProtoVersion; uint8_t type = 0; uint32_t senderId = 0; uint32_t bootId = 0; uint16_t txSeq = 0; };
void encodeHeader(const Header& h, uint8_t out[kHeaderLen]);
bool decodeHeader(const uint8_t* in, size_t len, Header* h);   // version==1 and known type only

struct Telemetry { uint32_t sampleBootId, fixTime; uint16_t sampleSeq, accuracyM, batteryMv; int32_t lat, lon; uint8_t flags; };
enum : uint8_t { TF_FIX_VALID = 1, TF_TIME_VALID = 2, TF_LOW_BATT = 4,
       TF_PROTECTION_WEAK = 0x08,   // D5: the collar cannot guarantee protection (chip temperature, power, GNSS)
       TF_SIGNALLED = 0x10 };       // D5: a signal was given (or would have been, in shadow mode) since the last acknowledged telemetry
struct CmdAck { uint32_t cmdSeq, appliedConfigVersion; uint8_t status; };
struct ConfigBegin { uint32_t configVersion, blobCrc; uint16_t totalBytes; uint8_t fragmentCount; };
struct ConfigFragment { uint32_t configVersion; uint8_t index, count; uint8_t len; uint8_t data[kFragData]; };
struct ConfigCommit { uint32_t configVersion; };
// PROPOSED EXTENSION (2026-12-14, not approved by the owner, not verified on hardware): "this collar has no fence as of version v".
struct ConfigClear { uint32_t configVersion; };
struct ConfigAck { uint32_t configVersion; uint8_t status; };
struct ConfigProgress { uint32_t configVersion; uint8_t mask, state; };
struct Command { uint32_t cmdSeq, expiresAt; uint16_t argument; uint8_t command; };
struct Status { uint32_t configVersion, lastCmdSeq; };

struct Payload {
  Payload() { memset(this, 0, sizeof(*this)); }
  uint8_t type = 0;
  Telemetry tel; CmdAck cmdAck; ConfigBegin begin; ConfigFragment frag; ConfigCommit commit;
  ConfigAck cfgAck; ConfigProgress progress; ConfigClear clear; Command cmd; Status status;
};
// Strict decode of the plaintext of a frame of `type`; false on any malformed/out-of-range content.
bool decodePayload(uint8_t type, const uint8_t* in, size_t len, Payload* p);
// Encode (+validate). Returns plaintext length, 0 on invalid input or short buffer.
size_t encodePayload(const Payload& p, uint8_t* out, size_t cap);

// ---- frame seal / open (header is AAD, payload encrypted, MIC 8) ----
size_t sealFrame(Aead& aead, const Header& h, const uint8_t* pt, size_t ptLen, uint8_t* out, size_t cap);
enum class OpenResult : uint8_t { OK, BAD_LENGTH, BAD_HEADER, BAD_MIC };
OpenResult openFrame(Aead& aead, const uint8_t* frame, size_t len, Header* h, uint8_t* pt, size_t ptCap, size_t* ptLen);

// ---- config blob ----
struct ConfigBlob {
  uint32_t version = 0; uint8_t vertexCount = 0; VertexE7 v[kMaxVertices];
  uint16_t boundaryMarginM = 0; uint32_t validUntil = 0; uint8_t policyFlags = 0;
};
size_t buildConfigBlob(const ConfigBlob& b, uint8_t* out, size_t cap);   // 0 on invalid
enum class BlobStatus : uint8_t { OK, LENGTH, FLAGS, GEOMETRY };
BlobStatus parseConfigBlob(const uint8_t* in, size_t len, ConfigBlob* b);
size_t fragmentCountFor(size_t totalBytes);                              // ceil(total/229)
size_t fragmentOffset(size_t index) ;                                    // index*229
size_t fragmentLen(size_t totalBytes, size_t index);                     // 0 if out of range
// 0 = no expiry data valid: validUntil==0 is treated as ALREADY EXPIRED (fail closed).
bool blobProtectionAvailable(const ConfigBlob& b, bool timeValid, uint32_t utcSec);

// ---- airtime: SF10 BW125 CR4/5 preamble 8 explicit header CRC on, exact integer microseconds ----
uint32_t airtimeUs(size_t payloadLen);
inline uint32_t airtimeUsForPlaintext(size_t ptLen) { return airtimeUs(ptLen + kHeaderLen + kMicLen); }

// Rolling budget (default 1 % of one hour = 36 s). Charged per transmitter incl. retries/ACKs/config.
class AirtimeBudget {
 public:
  static constexpr size_t kRing = 128;
  explicit AirtimeBudget(uint32_t permille = 10) { setPermille(permille); reset(); }
  void setPermille(uint32_t pm) { permille_ = pm > 10 ? 10 : pm; }   // may only tighten the 1 % constant
  void reset() { head_ = 0; count_ = 0; }
  // After a reboot the earlier hour is unknown (no clock survives it, the ring is RAM): pre-charge all but kBootAllowanceUs of the
  // hour budget (decays 1 h after boot). The allowance (7 s, about 13 telemetry frames of 43 B or one maximum config transfer) keeps
  // a collar or base reachable right after power-up. Bound: an hour with R reboots holds at most 36 s + R * 7 s, so one reboot can
  // reach 43 s (1.19 %) in the worst case. The 1 % cap is a project cap, not a verified legal limit (lora-protocol.md).
  // The firmware calls this at EVERY power-up, the very first one of a collar included.
  static constexpr uint32_t kBootAllowanceUs = 7000000u;
  void startAfterReboot(uint32_t nowMs);
  uint32_t usedUs(uint32_t nowMs) const;
  uint32_t limitUs() const { return (uint32_t)(3600000000ull / 1000ull * permille_); }
  bool canTransmit(uint32_t nowMs, uint32_t airtimeUs) const;
  bool record(uint32_t nowMs, uint32_t airtimeUs);   // false when the ring is full (caller must not send)
 private:
  uint32_t permille_;
  struct E { uint32_t ms; uint32_t us; } e_[kRing];
  size_t head_, count_;
};

// ---- replay window: per (senderId, direction, senderBootId). Window 32 (lora-protocol). ----
enum class ReplayVerdict : uint8_t { ACCEPT, ACCEPT_NEW_BOOT, DUPLICATE, TOO_OLD, BOOT_ROLLBACK };
class ReplayWindow {
 public:
  ReplayWindow() { reset(); }
  void reset() { have_ = false; boot_ = 0; high_ = 0; bitmap_ = 0; }
  ReplayVerdict check(uint32_t bootId, uint16_t seq) const;      // no state change
  void commit(uint32_t bootId, uint16_t seq);                     // call only after check() accepted + MIC ok
  static constexpr size_t kSerialLen = 11;
  void serialize(uint8_t out[kSerialLen]) const;
  bool deserialize(const uint8_t* in, size_t len);
  bool have() const { return have_; }
  uint32_t boot() const { return boot_; }
  uint16_t high() const { return high_; }
 private:
  bool have_; uint32_t boot_; uint16_t high_; uint32_t bitmap_;
};

}  // namespace qc
