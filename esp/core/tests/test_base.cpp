// Tests of the BASE radio (qc_base.*): the real CollarLink on one side, BaseRadio on the other, over MemStore + the INSECURE test AEAD.
// Host tests only. Parity with the JS emulator is checked by golden-base.json (test_base_golden.cpp).
#include "harness.h"
#include "test_support.h"
#include "../qc_base.h"

using namespace qc;

namespace {
const uint32_t kCollar = 0xC011A5u, kBase = 0xBA5E01u, kUtc = 1800000000u;

struct World {
  MemStore bs, cs; InsecureTestAead aead; BaseRadio base; CollarLink collar;
  uint64_t now = 1000000; int slot = -1; uint8_t blob[kMaxBlob]; size_t blobLen = 0;
  World() {
    CHECK(BaseCounters::provision(&bs));
    base.begin(kBase, &bs);
    slot = base.addCollar("11111111", kCollar, &aead);
    CHECK(slot == 0);
    CHECK(CollarLink::provision(&cs, false, BootFloor::brandNew()));
    CHECK(collar.init(&cs, kCollar, kBase, 0));
    blobLen = makeBlob(1, 51.17, 71.45, 5, blob, sizeof blob);
    CHECK(blobLen > 0);
  }
  BaseNow bn() const { BaseNow n; n.monoMs = now; n.utcMs = (uint64_t)kUtc * 1000 + now; return n; }
  void offerFence(uint32_t v) {
    blobLen = makeBlob(v, 51.17, 71.45, 5, blob, sizeof blob);
    BaseCache& k = base.cache(0);
    k.cfgVersion = v; k.clear = false; k.offeredAtMs = now; k.hasBlob = true; k.blobVersion = v; k.blobLen = (uint16_t)blobLen; memcpy(k.blob, blob, blobLen);
  }
  void offerClear(uint32_t v) { BaseCache& k = base.cache(0); k.cfgVersion = v; k.clear = true; k.offeredAtMs = now; k.hasBlob = false; }
  void offerCommand(uint32_t seq, uint16_t arg, uint32_t expiresAt) {
    BaseCommand& c = base.cache(0).command; c.present = true; c.seq = seq; c.commandByte = CMD_SET_POLL_SECONDS; c.argument = arg; c.expiresAtSec = expiresAt;
  }
  // One collar uplink -> base -> (RX1) downlink -> collar. Returns the base result.
  BaseUplink cycle(bool wantStatus = false, AirtimeBudget* cb = nullptr) {
    now += 60000;
    uint8_t f[kMaxFrame]; Uplink k; Telemetry t; memset(&t, 0, sizeof t); t.lat = 511700000; t.lon = 714500000; t.accuracyM = 5; t.batteryMv = 3900; t.flags = 3; t.fixTime = kUtc;
    t.sampleSeq = (uint16_t)(now / 60000);
    BaseUplink r;
    const size_t n = collar.buildUplink(aead, &t, wantStatus, (uint32_t)now, cb, f, sizeof f, &k);
    if (!n) return r;
    base.onUplink(f, n, bn(), &r);
    if (r.ok && r.hasDownlink) collar.onFrame(aead, r.downlink, r.downlinkLen, (uint32_t)now + 400, true, kUtc);
    return r;
  }
  bool runUntil(bool (*done)(World&), int max = 30) { for (int i = 0; i < max; i++) { cycle(); if (done(*this)) return true; } return false; }
};
}  // namespace

TEST(base_counters_provision_and_exhaustion) {
  MemStore s; BaseRadio r; r.begin(kBase, &s);
  CHECK(!r.radioOk());                                   // nothing provisioned: the base never transmits with an unknown counter
  CHECK_EQ((int)r.radioOffReason(), (int)RadioOff::COUNTER);
  CHECK(BaseCounters::provision(&s));
  BaseCounters c; c.bind(&s, kBase);
  CHECK(c.init()); CHECK_EQ(c.boot(), 1);
  uint32_t b = 0; uint16_t q = 0;
  for (uint32_t i = 0; i < 65536; i++) { CHECK(c.next(&b, &q)); if (i == 0) CHECK_EQ(q, 0); if (i == 65535) CHECK_EQ(q, 65535); }
  CHECK_EQ(b, 1);
  CHECK(c.next(&b, &q)); CHECK_EQ(b, 2); CHECK_EQ(q, 0);   // exhausted: a NEW persisted counter value, txSeq restarts
  BaseCounters d; d.bind(&s, kBase); CHECK(d.init()); CHECK_EQ(d.boot(), 3);   // persisted before use: a reboot never repeats a (boot, seq)
  s.failWriteAfter = s.writes;
  for (uint32_t i = 0; i < 65536; i++) d.next(&b, &q);
  CHECK(!d.next(&b, &q)); CHECK_EQ((int)d.off(), (int)RadioOff::COUNTER);   // counter write refused: radio off, no frame without a persisted counter
}

TEST(base_reboot_gets_new_boot_id_and_reads_replay) {
  World w;
  BaseUplink r = w.cycle(); CHECK(r.ok); CHECK_EQ(r.header.bootId, 1);
  uint8_t f[kMaxFrame]; Uplink k; Telemetry t; memset(&t, 0, sizeof t); t.flags = 3; t.fixTime = kUtc;
  const size_t n = w.collar.buildUplink(w.aead, &t, false, 5, nullptr, f, sizeof f, &k);
  w.base.onUplink(f, n, w.bn(), &r); CHECK(r.ok);
  CHECK(w.base.reboot(w.bn())); CHECK(w.base.radioOk());
  w.base.onUplink(f, n, w.bn(), &r);                     // the very same frame after the reboot: the replay window survived
  CHECK(!r.ok); CHECK_EQ((int)r.reason, (int)BaseReject::DUPLICATE);
  CHECK(!w.base.collar(0)->replayBad);
}

TEST(base_rejects) {
  World w; BaseUplink r;
  uint8_t f[kMaxFrame]; Uplink k; Telemetry t; memset(&t, 0, sizeof t); t.flags = 3; t.fixTime = kUtc;
  const size_t n = w.collar.buildUplink(w.aead, &t, false, 5, nullptr, f, sizeof f, &k);
  CHECK(n > 0);
  w.base.onUplink(f, 5, w.bn(), &r); CHECK_EQ((int)r.reason, (int)BaseReject::BAD_HEADER);
  w.base.onUplink(nullptr, 0, w.bn(), &r); CHECK_EQ((int)r.reason, (int)BaseReject::BAD_HEADER);
  uint8_t g[kMaxFrame]; memcpy(g, f, n); g[n - 1] ^= 1;
  w.base.onUplink(g, n, w.bn(), &r); CHECK_EQ((int)r.reason, (int)BaseReject::BAD_MIC);
  memcpy(g, f, n); g[4] ^= 0x10;                          // other sender id
  w.base.onUplink(g, n, w.bn(), &r); CHECK_EQ((int)r.reason, (int)BaseReject::UNKNOWN_SENDER);
  memcpy(g, f, n); g[1] = (uint8_t)MsgType::COMMAND;      // a downlink type on the uplink path
  w.base.onUplink(g, n, w.bn(), &r); CHECK_EQ((int)r.reason, (int)BaseReject::WRONG_DIRECTION);
  w.base.silent = true; w.base.onUplink(f, n, w.bn(), &r); CHECK_EQ((int)r.reason, (int)BaseReject::BASE_DOWN); w.base.silent = false;
  w.base.onUplink(f, n, w.bn(), &r); CHECK(r.ok);
  w.base.onUplink(f, n, w.bn(), &r); CHECK_EQ((int)r.reason, (int)BaseReject::DUPLICATE);
  CHECK_EQ(w.base.stats.rx, 1);
  CHECK(w.base.stats.rejected[(size_t)BaseReject::DUPLICATE] == 1 && w.base.stats.rejected[(size_t)BaseReject::BAD_MIC] == 1);
  // authenticated but malformed payload: a TELEMETRY header with a 2-byte plaintext
  Header h; h.type = (uint8_t)MsgType::TELEMETRY; h.senderId = kCollar; h.bootId = 9; h.txSeq = 0;
  const uint8_t pt[2] = {1, 2}; uint8_t bad[64]; const size_t bl = sealFrame(w.aead, h, pt, 2, bad, sizeof bad);
  w.base.onUplink(bad, bl, w.bn(), &r); CHECK_EQ((int)r.reason, (int)BaseReject::BAD_PAYLOAD);
}

TEST(base_telemetry_packet_fields) {
  World w; BaseUplink r = w.cycle();
  CHECK(r.ok && r.hasPkt);
  CHECK(r.pkt.fixValid && r.pkt.timeValid && r.pkt.hasSampleTime);
  CHECK_EQ(r.pkt.latE7, 511700000); CHECK_EQ(r.pkt.lonE7, 714500000); CHECK_EQ(r.pkt.accuracyM, 5);
  CHECK(r.pkt.sampleTimeMs == (uint64_t)kUtc * 1000);
  CHECK(!r.pkt.hasCfg);                                   // the base has not heard a config version from this collar yet
  CHECK(!r.hasDownlink);                                  // no command, no config: no downlink
}

TEST(base_replay_store_fault_turns_radio_off_before_any_answer) {
  World w; w.offerCommand(5, 120, kUtc + 600);
  w.bs.failWriteOf = (int)(kReplayRecordBase + 0);
  BaseUplink r = w.cycle();
  CHECK(!r.ok); CHECK_EQ((int)r.reason, (int)BaseReject::STORE_FAULT);
  CHECK(!r.hasDownlink); CHECK(!r.hasPkt);
  CHECK(!w.base.radioOk()); CHECK_EQ((int)w.base.radioOffReason(), (int)RadioOff::STORE);
  w.bs.failWriteOf = -1; r = w.cycle(); CHECK_EQ((int)r.reason, (int)BaseReject::RADIO_OFF);   // stays off until a reboot
}

TEST(base_full_fence_transfer_with_real_collar) {
  World w; w.offerFence(1);
  CHECK(w.runUntil([](World& x) { return x.collar.hasConfig(); }));
  CHECK_EQ(w.collar.appliedConfigVersion(), 1);
  const BaseCollar* c = w.base.collar(0);
  CHECK(c->xfer.valid); CHECK(c->xfer.t.downlinks <= kBaseMaxDownlinks);
  for (int i = 0; i < 4; i++) w.cycle();                  // the collar's CONFIG_ACK (and STATUS) reach the base
  CHECK(w.base.collar(0)->known && w.base.collar(0)->knownApplied == 1);
  bool ack = false;
  for (size_t i = 0; i < w.base.outcomeCount(); i++) { const BaseOutcome& o = w.base.outcomeAt(i); if (o.isCfg && o.ackId == 1 && o.ackStatus == CFG_APPLIED && o.hasCfgVersion && o.cfgVersion == 1) ack = true; }
  CHECK(ack);
  const uint32_t d = w.base.stats.downlinks; for (int i = 0; i < 3; i++) w.cycle();
  CHECK_EQ(w.base.stats.downlinks, d);                    // done: nothing more is sent
  CHECK(!w.base.wantsBlob(0, nullptr));
}

TEST(base_clear_transfer_with_real_collar) {
  World w; w.offerFence(1);
  CHECK(w.runUntil([](World& x) { return x.collar.hasConfig(); }));
  for (int i = 0; i < 4; i++) w.cycle();
  w.offerClear(2);
  CHECK(w.runUntil([](World& x) { return x.collar.isCleared(); }));
  CHECK_EQ(w.collar.appliedConfigVersion(), 2);
  for (int i = 0; i < 4; i++) w.cycle();
  CHECK(w.base.collar(0)->hasKind && w.base.collar(0)->kindClear && w.base.collar(0)->knownApplied == 2);
}

TEST(base_command_downlink_ack_and_no_repeat) {
  World w; w.offerCommand(7, 120, kUtc + 3600);
  BaseUplink r = w.cycle();
  CHECK(r.ok && r.hasDownlink); CHECK_EQ(r.downType, (int)MsgType::COMMAND);
  CHECK_EQ(w.collar.pollSeconds(), 120); CHECK_EQ(w.collar.lastCmdSeq(), 7);
  r = w.cycle();                                          // the collar's CMD_ACK
  CHECK(r.ok); CHECK(!r.hasDownlink);                     // acked: not offered again
  bool ack = false;
  for (size_t i = 0; i < w.base.outcomeCount(); i++) { const BaseOutcome& o = w.base.outcomeAt(i); if (!o.isCfg && o.ackId == 7 && o.ackStatus == CMD_APPLIED) ack = true; }
  CHECK(ack);
  r = w.cycle(); CHECK(!r.hasDownlink);
}

TEST(base_command_expired_or_unencodable_is_not_sent) {
  World w; w.offerCommand(7, 120, kUtc - 5);              // expired at the base
  BaseUplink r = w.cycle(); CHECK(r.ok); CHECK(!r.hasDownlink);
  CHECK(w.base.eventCount() >= 1 && w.base.eventAt(0).kind == BaseEventKind::COMMAND_EXPIRED_AT_BASE);
  World v; v.offerCommand(8, 120, kUtc + 600); v.base.cache(0).command.commandByte = 0;
  r = v.cycle(); CHECK(!r.hasDownlink); CHECK(v.base.eventAt(0).kind == BaseEventKind::COMMAND_UNENCODABLE);
  World u; u.offerCommand(9, 5, kUtc + 3600);              // argument below the 60 s floor: the base does not judge it, the COLLAR refuses it
  r = u.cycle(); CHECK(r.hasDownlink); u.cycle();
  bool rej = false; for (size_t i = 0; i < u.base.outcomeCount(); i++) if (!u.base.outcomeAt(i).isCfg && u.base.outcomeAt(i).ackStatus == CMD_REJ_ARGUMENT) rej = true;
  CHECK(rej);
}

TEST(base_airtime_refusal_does_not_eat_one_of_the_12_downlinks) {
  World w; w.offerFence(1);
  AirtimeBudget full(10); full.reset();
  const uint32_t before = w.base.stats.downlinks;
  for (int i = 0; i < 40; i++) w.base.budget.record((uint32_t)w.now, 1000000);   // 40 s in the last hour: over 36 s
  BaseUplink r = w.cycle(); CHECK(r.ok && !r.hasDownlink);
  r = w.cycle(); CHECK(!r.hasDownlink);
  CHECK(w.base.stats.budgetDeferred >= 2); CHECK_EQ(w.base.stats.downlinks, before);
  CHECK(w.base.eventAt(0).kind == BaseEventKind::BUDGET_DEFERRED);
  CHECK_EQ(w.base.collar(0)->xfer.t.downlinks, 0);        // the refusals were not counted as transmitted downlinks
}

TEST(base_reconcile_beacon_after_collar_reboot) {
  World w; w.offerFence(1);
  CHECK(w.runUntil([](World& x) { return x.collar.hasConfig(); }));
  for (int i = 0; i < 4; i++) w.cycle();
  CHECK(w.collar.init(&w.cs, kCollar, kBase, 0)); CHECK(w.collar.awaitingBaseConfirmation());
  bool beacon = false;
  for (int i = 0; i < 6 && !beacon; i++) { BaseUplink r = w.cycle(true); beacon = r.hasDownlink && r.downType == (int)MsgType::CONFIG_COMMIT; }
  CHECK(beacon); CHECK(!w.collar.awaitingBaseConfirmation());
}

TEST(base_crc_rejection_retries_after_cooldown_and_new_offer) {
  World w; w.offerFence(1); w.base.faults.wrongBlobCrc = 1;
  for (int i = 0; i < 8; i++) w.cycle();
  CHECK(!w.collar.hasConfig()); CHECK(w.base.collar(0)->xfer.t.rejected); CHECK_EQ(w.base.collar(0)->xfer.t.rejectStatus, CFG_REJ_CRC);
  for (int i = 0; i < 3; i++) { w.cycle(); }
  CHECK(!w.collar.hasConfig());   // cooldown (300 s) not over, no new offer: still terminal
  w.now += 400000; w.base.cache(0).offeredAtMs = w.now;                  // the server offers the version again after the cooldown
  CHECK(w.runUntil([](World& x) { return x.collar.hasConfig(); }));
  CHECK_EQ(w.base.collar(0)->xfer.retries, 1);
  bool ev = false; for (size_t i = 0; i < w.base.eventCount(); i++) if (w.base.eventAt(i).kind == BaseEventKind::TRANSFER_RETRY) ev = true;
  CHECK(ev);
}

TEST(base_geometry_rejection_is_terminal_until_new_version) {
  World w; w.offerFence(1);
  // build a blob whose CRC is right but whose geometry is invalid: two identical vertices
  uint8_t b[kMaxBlob]; ConfigBlob cb; cb.version = 1; cb.vertexCount = 3; cb.boundaryMarginM = 3; cb.validUntil = 2000000000u; cb.policyFlags = POLICY_SIGNALS_ENABLED;
  cb.v[0].lat = 511700000; cb.v[0].lon = 714500000; cb.v[1] = cb.v[0]; cb.v[2].lat = 511710000; cb.v[2].lon = 714510000;
  const size_t n = buildConfigBlob(cb, b, sizeof b);
  if (n == 0) return;                                     // the encoder itself refuses it: nothing to transfer
  BaseCache& k = w.base.cache(0); k.hasBlob = true; k.blobVersion = 1; k.blobLen = (uint16_t)n; memcpy(k.blob, b, n);
  for (int i = 0; i < 10; i++) w.cycle();
  CHECK(!w.collar.hasConfig());
  CHECK(w.base.collar(0)->xfer.t.rejected);
  w.now += 2000000; w.base.cache(0).offeredAtMs = w.now; for (int i = 0; i < 5; i++) w.cycle();
  CHECK_EQ(w.base.collar(0)->xfer.retries, 0);            // GEOMETRY is not retryable
}

// ---- fail-closed replay state (plan 4.1, finding В12) ----
TEST(base_corrupt_replay_record_fails_closed) {
  World w; w.offerCommand(3, 120, kUtc + 600);
  BaseUplink r = w.cycle(); CHECK(r.ok);
  std::vector<uint8_t>& rec = w.bs.m[(int)kReplayRecordBase];
  CHECK(rec.size() == 19);
  rec[2] ^= 0x40;                                         // bit rot in the stored window
  CHECK(w.base.reboot(w.bn()));
  CHECK(w.base.collar(0)->replayBad);
  w.base.cache(0).command.present = true; w.base.cache(0).command.seq = 4;
  r = w.cycle();
  CHECK(!r.ok); CHECK_EQ((int)r.reason, (int)BaseReject::REPLAY_STATE_BAD);
  CHECK(!r.hasPkt); CHECK(!r.hasDownlink);                // dropped, not forwarded, not answered
  CHECK(w.base.stats.rejected[(size_t)BaseReject::REPLAY_STATE_BAD] >= 1);
  CHECK(w.base.radioOk());                                // the radio of OTHER collars keeps working
}

TEST(base_replay_record_missing_truncated_unreadable_or_foreign_is_bad) {
  for (int kind = 0; kind < 4; kind++) {
    World w; w.cycle();
    if (kind == 0) w.bs.m.erase((int)kReplayRecordBase);                      // missing for a collar that HAD one
    if (kind == 1) w.bs.m[(int)kReplayRecordBase].resize(12);                 // truncated
    if (kind == 2) w.bs.failReadOf = (int)kReplayRecordBase;                  // unreadable
    if (kind == 3) { std::vector<uint8_t>& r = w.bs.m[(int)kReplayRecordBase]; r[11] ^= 1; putU32(&r[15], crc32(r.data(), 15)); }   // valid CRC, other collarId
    w.base.reboot(w.bn());
    CHECK(w.base.collar(0)->replayBad);
    w.bs.failReadOf = -1;
    BaseUplink r = w.cycle(); CHECK_EQ((int)r.reason, (int)BaseReject::REPLAY_STATE_BAD);
  }
}

TEST(base_new_collar_without_record_is_allowed_and_old_one_is_not) {
  World w; InsecureTestAead a2; a2.key = 0x33;
  const int s2 = w.base.addCollar("22222222", 0xC0FFEEu, &a2);   // new collar: its initial empty window is written and read back
  CHECK(s2 == 1); CHECK(!w.base.collar(1)->replayBad);
  CHECK(w.bs.m.count((int)kReplayRecordBase + 1) == 1);
  w.base.reboot(w.bn()); CHECK(!w.base.collar(1)->replayBad);   // reboot right after add: the empty record is read back fine
  w.bs.m.erase((int)kReplayRecordBase + 1); w.base.reboot(w.bn()); CHECK(w.base.collar(1)->replayBad);
  MemStore full; full.failAllWrites = true; BaseRadio r; r.begin(kBase, &full);
  CHECK(r.addCollar("33333333", 1, &a2) == -1);            // a collar whose record cannot be created is not added
}

TEST(base_new_key_or_reset_clears_replay_state_bad) {
  World w; w.cycle(); w.bs.m[(int)kReplayRecordBase][0] ^= 1; w.base.reboot(w.bn()); CHECK(w.base.collar(0)->replayBad);
  CHECK(w.base.resetReplay(0)); CHECK(!w.base.collar(0)->replayBad);
  BaseUplink r = w.cycle(); CHECK(r.ok);
  w.bs.m[(int)kReplayRecordBase][1] ^= 1; w.base.reboot(w.bn()); CHECK(w.base.collar(0)->replayBad);
  InsecureTestAead nk; nk.key = 0x77;
  CHECK(w.base.rekeyCollar("11111111", kCollar, &nk) == 0);   // same collar id, EXPLICIT new key: fresh window, state cleared
  CHECK(!w.base.collar(0)->replayBad);
  r = w.cycle();                                            // frames sealed with the OLD key no longer authenticate
  CHECK(!r.ok); CHECK_EQ((int)r.reason, (int)BaseReject::BAD_MIC);
  w.bs.failWriteOf = (int)kReplayRecordBase; CHECK(!w.base.resetReplay(0));   // a store fault while resetting: reported, not hidden
}

TEST(base_table_capacity_and_lookup) {
  MemStore s; BaseCounters::provision(&s); BaseRadio r; r.begin(kBase, &s); InsecureTestAead a;
  for (uint32_t i = 0; i < kBaseMaxCollars; i++) { char code[16]; snprintf(code, sizeof code, "%08u", (unsigned)(10000000 + i)); CHECK(r.addCollar(code, 100 + i, &a) == (int)i); }
  CHECK(r.addCollar("99999999", 999, &a) == -1);
  CHECK_EQ(r.collarCount(), kBaseMaxCollars);
  CHECK_EQ(r.slotOfCollar(105), 5); CHECK_EQ(r.slotOfCode("10000007"), 7); CHECK_EQ(r.slotOfCode("nope"), -1);
  CHECK(r.collar(16) == nullptr);
}

TEST(base_outcome_ring_dedupes_and_drops_oldest) {
  World w;
  // 40 distinct CMD_ACKs: the ring keeps the newest 32 and counts the dropped
  for (uint32_t i = 0; i < 40; i++) {
    Header h; h.type = (uint8_t)MsgType::CMD_ACK; h.senderId = kCollar; h.bootId = 1; h.txSeq = (uint16_t)i;
    uint8_t pt[16]; Payload p; p.type = h.type; p.cmdAck.cmdSeq = 100 + i; p.cmdAck.appliedConfigVersion = 0; p.cmdAck.status = CMD_APPLIED;
    const size_t n = encodePayload(p, pt, sizeof pt); uint8_t f[64]; const size_t fl = sealFrame(w.aead, h, pt, n, f, sizeof f);
    BaseUplink r; w.base.onUplink(f, fl, w.bn(), &r); CHECK(r.ok);
  }
  CHECK_EQ(w.base.outcomeCount(), kBaseOutcomeCap); CHECK_EQ(w.base.stats.outcomesDropped, 8);
  CHECK_EQ(w.base.outcomeAt(0).ackId, 108);
  w.base.removeOutcome(0); CHECK_EQ(w.base.outcomeCount(), kBaseOutcomeCap - 1); CHECK_EQ(w.base.outcomeAt(0).ackId, 109);
}

TEST(base_cold_boot_restores_replay_window_fail_closed) {
  World w; uint8_t f[kMaxFrame]; Uplink k; Telemetry t; memset(&t, 0, sizeof t); t.flags = 3; t.fixTime = kUtc;
  BaseUplink r; w.cycle();
  const size_t n = w.collar.buildUplink(w.aead, &t, false, 7, nullptr, f, sizeof f, &k);
  w.base.onUplink(f, n, w.bn(), &r); CHECK(r.ok);
  // a NEW BaseRadio over the same store (power cycle): the window comes back from the record
  BaseRadio cold; cold.begin(kBase, &w.bs); CHECK_EQ(cold.restoreCollar("11111111", kCollar, &w.aead), 0);
  CHECK(!cold.collar(0)->replayBad);
  cold.onUplink(f, n, w.bn(), &r); CHECK(!r.ok); CHECK_EQ((int)r.reason, (int)BaseReject::DUPLICATE);   // the old frame is still a duplicate
  // a plain add of a known collar never resets its window
  CHECK_EQ(cold.addCollar("11111111", kCollar, &w.aead), 0); cold.onUplink(f, n, w.bn(), &r); CHECK_EQ((int)r.reason, (int)BaseReject::DUPLICATE);
  // corrupt record: REPLAY_STATE_BAD, frames dropped (the old frame must not be accepted as new)
  w.bs.m[(int)kReplayRecordBase][2] ^= 1;
  BaseRadio bad; bad.begin(kBase, &w.bs); CHECK_EQ(bad.restoreCollar("11111111", kCollar, &w.aead), 0);
  CHECK(bad.collar(0)->replayBad); bad.onUplink(f, n, w.bn(), &r); CHECK(!r.ok); CHECK_EQ((int)r.reason, (int)BaseReject::REPLAY_STATE_BAD);
  // missing record: the same
  w.bs.m.erase((int)kReplayRecordBase);
  BaseRadio gone; gone.begin(kBase, &w.bs); gone.restoreCollar("11111111", kCollar, &w.aead); CHECK(gone.collar(0)->replayBad);
  CHECK(w.bs.m.count((int)kReplayRecordBase) == 0);                                          // restore wrote nothing
  // explicit key change is the only way back
  CHECK_EQ(gone.rekeyCollar("11111111", kCollar, &w.aead), 0); CHECK(!gone.collar(0)->replayBad);
  // codes: exactly 8 digits
  BaseRadio c2; c2.begin(kBase, &w.bs);
  CHECK_EQ(c2.addCollar("1234567", 1, &w.aead), -1); CHECK_EQ(c2.addCollar("123456789", 1, &w.aead), -1); CHECK_EQ(c2.addCollar("1234567x", 1, &w.aead), -1); CHECK_EQ(c2.addCollar(nullptr, 1, &w.aead), -1);
  CHECK_EQ(c2.addCollar("12345678", 1, &w.aead), 0);
}
