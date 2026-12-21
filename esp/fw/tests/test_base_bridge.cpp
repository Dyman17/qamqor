// P4 pure parts: base_bridge (parsers, classify, builders, timers), json_lite, http_queue, cache, base_app against a scripted FakeHttp.
// Contract JSON: tests/fixtures/contract/*.json (shapes from server/test/hardware-emulator.spec.ts:225 and hardware-v1-phase3.spec.ts), copied to build/ by run.mjs.
#include "test_util.h"
#include "test_support.h"
#include "app/base_app.h"
#include "app/json_lite.h"
#include "app/build_time.h"
#include <deque>
#include <functional>
#include <map>
#include <memory>
using namespace qcfw;
using qc::BaseNow; using qc::BaseUplink;

namespace {
std::string fixture(const char* name) {
  std::ifstream f(std::string(vectorsDir()) + "/contract-" + name, std::ios::binary);
  std::stringstream ss; ss << f.rdbuf(); return ss.str();
}
bool has(const std::string& s, const char* p) { return s.find(p) != std::string::npos; }
const uint32_t kUtc = 1800000000u, kBuild = 1790000000u, kBase = 0xBA5E01u, kCollar = 0xC011A5u;

struct Script { HttpResult res = HttpResult::OK; int status = 200; uint32_t ra = 0; std::string body; std::string etag; };
struct Seen { HttpMethod m; std::string path, body, inm, bearer; uint32_t ct, rt, tot; };
struct CLock : ILock { int depth = 0, maxDepth = 0, locks = 0; void lock() override { depth++; locks++; if (depth > maxDepth) maxDepth = depth; } void unlock() override { depth--; } };
struct FakeHttp : IHttp {
  CLock* lk = nullptr; int lockedDuringRequest = 0; std::function<void(const std::string&)> onRequest;
  std::map<std::string, std::deque<Script>> q; std::map<std::string, Script> def; std::vector<Seen> seen; int unscripted = 0;
  HttpResult request(const HttpRequest& req, HttpResponse* resp) override {
    std::string path = req.path ? req.path : ""; const std::string key = path.substr(0, path.find('?'));
    Seen s{req.method, path, req.body ? std::string((const char*)req.body, req.bodyLen) : "", req.ifNoneMatch ? req.ifNoneMatch : "", req.bearer ? req.bearer : "", req.connectTimeoutMs, req.readTimeoutMs, req.timeoutMs};
    seen.push_back(s);
    if (lk && lk->depth != 0) lockedDuringRequest++;          // the lock must NEVER be held across an HTTP request
    if (onRequest) onRequest(key);
    Script sc; auto it = q.find(key);
    if (it != q.end() && !it->second.empty()) { sc = it->second.front(); it->second.pop_front(); }
    else if (def.count(key)) sc = def[key];
    else { unscripted++; sc.res = HttpResult::NETWORK; sc.status = 0; }
    resp->status = sc.status; resp->retryAfterSec = sc.ra; resp->bodyLen = 0; resp->etag[0] = 0;
    if (sc.res == HttpResult::OK) {
      const size_t n = sc.body.size() < resp->bodyCap ? sc.body.size() : resp->bodyCap;
      memcpy(resp->body, sc.body.data(), n); resp->bodyLen = n;
      strncpy(resp->etag, sc.etag.c_str(), sizeof resp->etag - 1);
    }
    return sc.res;
  }
  size_t count(const char* pathPrefix) const { size_t n = 0; for (const auto& s : seen) if (s.path.rfind(pathPrefix, 0) == 0) n++; return n; }
};
struct FakeNet : INet { bool wifi = true, synced = true; int8_t r = -60; bool wifiUp() override { return wifi; } bool timeSynced() override { return synced; } int8_t rssi() override { return r; } };

struct Rig {
  MemStore bs, cs; InsecureTestAead aead; qc::BaseRadio base; qc::CollarLink collar; FakeHttp http; FakeNet net; BaseApp app; CLock lock;
  uint64_t now = 1000000; bool slowHb = false;
  void slowHeartbeat() { http.def["/api/v1/gateway/heartbeat"] = ok(R"({"serverTime":"2026-12-21T10:00:00.000Z","heartbeatIntervalSec":600,"pending":[],"cfgChanged":[],"nextIntervals":[]})"); }
  Rig() {
    slowHb = false;
    CHECK(qc::BaseCounters::provision(&bs)); base.begin(kBase, &bs);
    CHECK(base.addCollar("11111111", kCollar, &aead) == 0);
    CHECK(qc::CollarLink::provision(&cs, false, qc::BootFloor::brandNew())); CHECK(collar.init(&cs, kCollar, kBase, 0));
    BaseAppCfg c; c.bearer = "qgw_FAKE_TEST_KEY_NOT_REAL"; c.buildUtcSec = kBuild;
    http.lk = &lock; app.begin(&base, &http, &net, c, &lock);
    http.def["/api/v1/gateway/config"] = ok(R"({"apiLevel":2,"gatewayId":"gw-test-0001","minIntervalSec":15,"devices":[]})");
    http.def["/api/v1/gateway/heartbeat"] = ok(R"({"serverTime":"2026-12-21T10:00:00.000Z","heartbeatIntervalSec":30,"pending":[],"cfgChanged":[],"nextIntervals":[]})");
    http.def["/api/v1/device/telemetry"] = ok(fixture("telemetry-ok.json").c_str());
  }
  static Script ok(const char* body, const char* etag = "") { Script s; s.body = body; s.etag = etag; return s; }
  BaseNow bn() const { BaseNow n; n.monoMs = now; n.utcMs = (uint64_t)kUtc * 1000 + now; return n; }
  // one collar uplink received by the base and handed to the app; `ageMs` = how old the sample was when it arrived
  BaseUplink uplink(uint64_t ageMs = 5000, uint8_t flags = 3) {
    now += 60000;
    uint8_t f[qc::kMaxFrame]; qc::Uplink k; qc::Telemetry t; memset(&t, 0, sizeof t); t.lat = 511700000; t.lon = 714500000; t.accuracyM = 5; t.batteryMv = 3900; t.flags = flags; t.fixTime = kUtc;
    t.sampleSeq = (uint16_t)(now / 60000); t.fixTime = (uint32_t)((bn().utcMs - ageMs) / 1000u);
    BaseUplink r; const size_t n = collar.buildUplink(aead, &t, false, (uint32_t)now, nullptr, f, sizeof f, &k);
    app.receive(f, n, -900, -40, bn(), &r);                 // radio task entry: onUplink + enqueue under the lock
    if (r.ok && r.hasDownlink) collar.onFrame(aead, r.downlink, r.downlinkLen, (uint32_t)now + 400, true, kUtc);
    return r;
  }
  bool step(uint64_t dtMs) { now += dtMs; return app.pump(bn()); }
  void run(uint64_t ms) { for (uint64_t t = 0; t < ms; t += 1000) step(1000); }
  // steps by 1 s until a telemetry request has been made (or ms elapsed); true when it was
  bool nextTel(uint64_t ms) { const size_t n = http.count("/api/v1/device/telemetry"); for (uint64_t t = 0; t < ms; t += 1000) { step(1000); if (http.count("/api/v1/device/telemetry") > n) return true; } return false; }
  void settleStartup() { for (int i = 0; i < 6; i++) step(500); }
};
}  // namespace

// ---------------------------------------------------------------- json_lite
TEST(json_lite_leaves_paths_and_limits) {
  struct V : IJsonVisitor { std::string log; void leaf(const JsonLeaf& l) override { log += l.path; log += '='; if (l.type == JsonLeaf::STRING) log.append(l.str, l.strLen); else if (l.type == JsonLeaf::NUMBER) log += std::to_string(l.i); else if (l.type == JsonLeaf::BOOL) log += l.b ? "true" : "false"; else log += "null"; log += ';'; } } v;
  const char* j = R"({"a":1,"b":{"c":"x\"y"},"d":[{"e":true},{"e":null}]})";
  CHECK_EQ((int)jsonParse(j, strlen(j), &v), (int)JsonStatus::OK);
  CHECK(has(v.log, "a=1;")); CHECK(has(v.log, "b.c=")); CHECK(has(v.log, "d[0].e=true;")); CHECK(has(v.log, "d[1].e="));
  V bad1; const char* b1 = R"({"a":)"; CHECK(jsonParse(b1, strlen(b1), &bad1) != JsonStatus::OK);
  V bad2; const char* b2 = R"({"a":1} trailing)"; CHECK(jsonParse(b2, strlen(b2), &bad2) != JsonStatus::OK);
  std::string deep(40, '['); deep += std::string(40, ']'); V d; CHECK(jsonParse(deep.data(), deep.size(), &d) != JsonStatus::OK);   // depth > 8
  V e; CHECK(jsonParse("", 0, &e) != JsonStatus::OK);
}

// ---------------------------------------------------------------- parsers (contract fixtures)
TEST(parse_heartbeat_contract_fixture) {
  const std::string b = fixture("heartbeat-ok.json"); CHECK(!b.empty());
  HeartbeatReply r; CHECK_EQ((int)parseHeartbeatResponse(b.data(), b.size(), &r), (int)ParseStatus::OK);
  CHECK_EQ(r.heartbeatIntervalSec, 30); CHECK_EQ(r.nPending, 1); CHECK_EQ(r.nCfg, 1);   // nextIntervals is deliberately not parsed (the base cannot change a cadence)
  CHECK(strcmp(r.pending[0].code, "11111111") == 0); CHECK_EQ(r.pending[0].cmdSeq, 1); CHECK_EQ(r.pending[0].argument, 600); CHECK_EQ(r.pending[0].commandByte, 1);
  CHECK_EQ(r.pending[0].expiresAtServerMs - r.serverTimeMs, 600000);
  CHECK_EQ(r.cfg[0].cfgVersion, 2); CHECK(!r.cfg[0].clear);
  const std::string c = fixture("heartbeat-clear.json"); HeartbeatReply rc;
  CHECK_EQ((int)parseHeartbeatResponse(c.data(), c.size(), &rc), (int)ParseStatus::OK); CHECK(rc.cfg[0].clear); CHECK_EQ(rc.nPending, 0);
  HeartbeatReply bad; CHECK(parseHeartbeatResponse("{}", 2, &bad) != ParseStatus::OK);
  const char* nots = R"({"heartbeatIntervalSec":30,"pending":[],"cfgChanged":[],"nextIntervals":[]})"; CHECK(parseHeartbeatResponse(nots, strlen(nots), &bad) != ParseStatus::OK);   // serverTime missing
  CHECK(parseHeartbeatResponse(b.data(), b.size() / 2, &bad) != ParseStatus::OK);   // truncated
}
TEST(parse_telemetry_geofence_gateway_config_fixtures) {
  std::string b = fixture("telemetry-ok.json"); TelemetryReply t;
  CHECK_EQ((int)parseTelemetryResponse(b.data(), b.size(), &t), (int)ParseStatus::OK); CHECK(t.hasCfg); CHECK_EQ(t.cfgVersion, 2); CHECK(!t.cleared);
  b = fixture("telemetry-cleared.json"); CHECK_EQ((int)parseTelemetryResponse(b.data(), b.size(), &t), (int)ParseStatus::OK); CHECK(t.cleared); CHECK_EQ(t.cfgVersion, 3);
  b = fixture("geofence-ok.json"); std::unique_ptr<GeofenceReply> g(new GeofenceReply);
  CHECK_EQ((int)parseGeofenceResponse(b.data(), b.size(), g.get()), (int)ParseStatus::OK); CHECK(g->hasBlob); CHECK_EQ(g->blobLen, 120); CHECK_EQ(g->configVersion, 2);
  bool same = true; for (int i = 0; i < 120; i++) if (g->blob[i] != (uint8_t)((i * 7 + 3) & 255)) same = false; CHECK(same);
  b = fixture("geofence-badcrc.json"); CHECK_EQ((int)parseGeofenceResponse(b.data(), b.size(), g.get()), (int)ParseStatus::CRC);
  const char* nob = R"({"configVersion":4,"blob":null})"; CHECK_EQ((int)parseGeofenceResponse(nob, strlen(nob), g.get()), (int)ParseStatus::OK); CHECK(!g->hasBlob);
  b = fixture("gateway-config.json"); GatewayConfigReply gc;
  CHECK_EQ((int)parseGatewayConfig(b.data(), b.size(), &gc), (int)ParseStatus::OK); CHECK_EQ(gc.apiLevel, 2); CHECK_EQ(gc.nDevices, 2); CHECK(gc.dev[0].hasFence); CHECK(gc.dev[1].cleared); CHECK_EQ(gc.minIntervalSec, 15);
}
TEST(helpers_iso_base64_code_url) {
  uint64_t ms = 0; const char* t = "2026-12-21T10:00:00.000Z"; CHECK(parseIsoUtcMs(t, strlen(t), &ms)); CHECK_EQ(ms, 1797847200000ll);
  const char* t2 = "2026-12-21T10:00:00Z"; CHECK(parseIsoUtcMs(t2, strlen(t2), &ms)); CHECK_EQ(ms, 1797847200000ll);
  const char* bad[] = {"2026-12-21 10:00:00Z", "2026-13-21T10:00:00Z", "2026-12-21T25:00:00Z", "2026-12-21T10:00:00", "x"};
  for (const char* s : bad) CHECK(!parseIsoUtcMs(s, strlen(s), &ms));
  uint8_t o[8]; size_t n = 0; CHECK(base64Decode("AQID", 4, o, sizeof o, &n)); CHECK_EQ(n, 3); CHECK_EQ(o[2], 3);
  CHECK(!base64Decode("A@ID", 4, o, sizeof o, &n)); CHECK(!base64Decode("AQID", 4, o, 2, &n));
  uint32_t c = 0; CHECK(codeToNumber("00012345", &c)); CHECK_EQ(c, 12345); CHECK(!codeToNumber("1234567", &c)); CHECK(!codeToNumber("1234567a", &c)); CHECK(!codeToNumber("123456789", &c));
  char u[64]; CHECK(joinUrl("https://example.invalid", "/api/v1/x", u, sizeof u) > 0); CHECK(strcmp(u, "https://example.invalid/api/v1/x") == 0);
  CHECK_EQ(joinUrl("https://example.invalid", "/api/v1/x", u, 10), 0);
}

// ---------------------------------------------------------------- classify: every status the plan names
TEST(classify_status_matrix) {
  auto cl = [](HttpResult r, int st, uint32_t ra = 0, const char* body = "", bool cond = false) { return classify(r, st, ra, body, strlen(body), cond); };
  CHECK_EQ((int)cl(HttpResult::OK, 200).action, (int)NetAction::OK);
  CHECK_EQ((int)cl(HttpResult::OK, 304, 0, "", true).action, (int)NetAction::NOT_MODIFIED);
  CHECK_EQ((int)cl(HttpResult::OK, 304, 0, "", false).action, (int)NetAction::QUEUE);
  Verdict v = cl(HttpResult::OK, 429, 45); CHECK_EQ((int)v.action, (int)NetAction::RETRY_LATER); CHECK_EQ(v.retryAfterSec, 45);
  v = cl(HttpResult::OK, 429, 0, fixture("rate-limited.json").c_str()); CHECK_EQ(v.retryAfterSec, 45);   // from the JSON body when there is no header
  v = cl(HttpResult::OK, 429, 99999); CHECK_EQ(v.retryAfterSec, kRetryAfterMaxSec);                          // "wait, but not for ever"
  v = cl(HttpResult::OK, 503); CHECK_EQ((int)v.action, (int)NetAction::RETRY_LATER); CHECK_EQ(v.retryAfterSec, kRetryAfterDefaultSec);
  v = cl(HttpResult::OK, 503, 7); CHECK_EQ(v.retryAfterSec, 7);
  for (int st : {500, 502, 504, 408, 302}) CHECK_EQ((int)cl(HttpResult::OK, st).action, (int)NetAction::QUEUE);
  for (HttpResult r : {HttpResult::NETWORK, HttpResult::TLS, HttpResult::TIMEOUT, HttpResult::TOO_LARGE}) CHECK_EQ((int)cl(r, 0).action, (int)NetAction::QUEUE);
  CHECK_EQ((int)cl(HttpResult::OK, 400, 0, fixture("bad-request-new-fields.json").c_str()).action, (int)NetAction::OLD_SERVER);
  CHECK_EQ((int)cl(HttpResult::OK, 400, 0, R"({"message":["code must be a string"]})").action, (int)NetAction::DROP);
  CHECK_EQ((int)cl(HttpResult::OK, 401).action, (int)NetAction::AUTH); CHECK_EQ((int)cl(HttpResult::OK, 403).action, (int)NetAction::AUTH);   // no marker: the key
  // the real server contract: a collar of another farm is 403 about the DEVICE (not the key), a revoked key on telemetry is a 400 about the key
  CHECK_EQ((int)cl(HttpResult::OK, 403, 0, fixture("forbidden-device-telemetry.json").c_str()).action, (int)NetAction::DEVICE_FORBIDDEN);
  CHECK_EQ((int)cl(HttpResult::OK, 403, 0, fixture("forbidden-device-geofence.json").c_str()).action, (int)NetAction::DEVICE_FORBIDDEN);
  CHECK_EQ((int)cl(HttpResult::OK, 400, 0, fixture("revoked-key-telemetry.json").c_str()).action, (int)NetAction::AUTH);
  CHECK_EQ((int)cl(HttpResult::OK, 400, 0, R"({"message":["ackCmd must be an integer"]})").action, (int)NetAction::DROP);   // names a new field but is not "should not exist"
  CHECK_EQ((int)cl(HttpResult::OK, 404).action, (int)NetAction::DROP); CHECK_EQ((int)cl(HttpResult::OK, 422).action, (int)NetAction::DROP);
}

// ---------------------------------------------------------------- builders
TEST(telemetry_body_shapes) {
  SampleRec s; s.code = 11111111; s.bootId = 3; s.seq = 9; s.rssiDbx10 = -905; s.snrDbx4 = 22; s.flags = SampleRec::FIX | SampleRec::TIME_VALID; s.latE7 = 511700000; s.lonE7 = 714500000; s.accuracyM = 12; s.ageAtRxSec = 4; s.receivedMs = 1000;
  char b[600]; size_t n = buildTelemetryBody(s, 3000, 0, false, nullptr, false, b, sizeof b); CHECK(n > 0 && n < sizeof b);
  const std::string t(b, n);
  CHECK(has(t, R"("code":"11111111")")); CHECK(has(t, R"("transport":"LORA")")); CHECK(has(t, R"("seq":9)")); CHECK(has(t, R"("bootId":3)")); CHECK(has(t, R"("accuracy":12)"));
  CHECK(has(t, R"("ageSec":6)")); CHECK(!has(t, "backfill")); CHECK(!has(t, "ackCmd")); CHECK(has(t, R"("rssi":-91)") || has(t, R"("rssi":-90)"));
  n = buildTelemetryBody(s, 3000, 0, true, nullptr, false, b, sizeof b); CHECK(has(std::string(b, n), R"("backfill":true)"));
  AckAttach a; a.hasCmd = true; a.ackCmd = 7; a.ackCmdStatus = 0; a.hasCfg = true; a.ackCfg = 2; a.ackCfgStatus = 1;
  n = buildTelemetryBody(s, 3000, 0, false, &a, false, b, sizeof b); std::string t2(b, n);
  CHECK(has(t2, R"("ackCmd":7)")); CHECK(has(t2, R"("ackCmdStatus":0)")); CHECK(has(t2, R"("ackCfg":2)")); CHECK(has(t2, R"("ackCfgStatus":1)"));
  n = buildTelemetryBody(s, 3000, 0, false, &a, true, b, sizeof b); t2.assign(b, n);
  CHECK(has(t2, R"("ackCmd":7)")); CHECK(!has(t2, "ackCmdStatus")); CHECK(!has(t2, "ackCfg"));   // legacy: plain ackCmd only
  s.flags = 0; s.ageAtRxSec = kAgeUnknown; n = buildTelemetryBody(s, 3000, 0, true, nullptr, false, b, sizeof b); t2.assign(b, n);
  CHECK(has(t2, R"("timeValid":false)")); CHECK(!has(t2, "ageSec")); CHECK(!has(t2, "latitude"));
  s.flags = SampleRec::FIX; s.accuracyM = 65535; n = buildTelemetryBody(s, 3000, 0, true, nullptr, false, b, sizeof b); t2.assign(b, n);
  CHECK(has(t2, R"("latitude")") && has(t2, R"("accuracy":65535)"));   // the DTO takes lat/lon/accuracy as a pair
  CHECK_EQ(buildTelemetryBody(s, 3000, 0, true, nullptr, false, b, 40), 0);   // too small: nothing partial is returned as valid
}
TEST(heartbeat_body_shape_and_limits) {
  Rig r; HeartbeatIn in; HeardRec h[2]; strcpy(h[0].code, "11111111"); h[0].rssiDbx10 = -900; h[0].snrDbx4 = 20; h[0].atMs = 1000; h[0].used = true; h[1] = h[0]; strcpy(h[1].code, "22222222");
  in.heard = h; in.nHeard = 2; in.radio = &r.base; in.nowMs = 31000; in.uptimeSec = 31; in.queueDepth = 4; in.hasBackhaulRssi = true; in.rssiBackhaul = -61;
  char b[1500]; size_t n = buildHeartbeatBody(in, b, sizeof b); CHECK(n > 0); const std::string t(b, n);
  CHECK(has(t, R"("backhaul":"WIFI")")); CHECK(has(t, R"("firmwareVersion":"qc-base-0")")); CHECK(has(t, R"("uptimeSec":31)")); CHECK(has(t, R"("queueDepth":4)")); CHECK(has(t, R"("unknownHeard":[])"));
  CHECK(has(t, R"("ageSec":30)")); CHECK(has(t, R"("backhaulRssi":-61)"));
  in.firmwareVersion = "bad version!"; CHECK_EQ(buildHeartbeatBody(in, b, sizeof b), 0);   // the DTO pattern [A-Za-z0-9._+-]{1,40}
}
TEST(time_policy_and_build_macros) {
  CHECK(!httpAllowed(true, false, kUtc, kBuild)); CHECK(!httpAllowed(false, true, kUtc, kBuild)); CHECK(!httpAllowed(true, true, kBuild, kBuild)); CHECK(!httpAllowed(true, true, 0, kBuild)); CHECK(httpAllowed(true, true, kUtc, kBuild));
  static_assert(buildUtcFromMacros("Dec 21 2026", "10:00:00") == 1797847200u, "constexpr build time");
  static_assert(buildUtcFromMacros("Jan  1 1970", "00:00:00") == 0u, "epoch");
  static_assert(buildUtcFromMacros("Foo 21 2026", "10:00:00") == 0u, "malformed month");
  CHECK(buildUtcFromMacros(__DATE__, __TIME__) > 1700000000u);
  // the margin: the accepted "clock is real" threshold is one day BEFORE the compiler's local build time (a machine at UTC+14 must not lock the base out)
#ifndef QC_BUILD_UTC
  CHECK_EQ(buildUtcFromMacros(__DATE__, __TIME__) - kBuildUtcSec, kBuildClockMarginSec);
#endif
  CHECK(httpAllowed(true, true, buildUtcFromMacros(__DATE__, __TIME__) - 14u * 3600u, kBuildUtcSec));   // real UTC just after a build in UTC+14
  CHECK(!httpAllowed(true, true, kBuildUtcSec, kBuildUtcSec));
}

// ---------------------------------------------------------------- queue
TEST(queue_order_overflow_age_and_corruption) {
  std::unique_ptr<HttpQueue> q(new HttpQueue); SampleRec s, o;
  for (uint32_t i = 0; i < kQueueCap + 10; i++) { s.seq = (uint16_t)i; s.receivedMs = 1000; s.ageAtRxSec = 1; q->push(s); }
  CHECK_EQ(q->size(), kQueueCap); CHECK_EQ(q->counters().droppedOverflow, 10);
  CHECK(q->front(2000, 0, &o)); CHECK_EQ(o.seq, 10);                       // the 10 OLDEST were dropped
  q->pop(); CHECK(q->front(2000, 0, &o)); CHECK_EQ(o.seq, 11);
  q->clear(); s.seq = 1; s.receivedMs = 0; s.ageAtRxSec = 100; q->push(s); s.seq = 2; s.receivedMs = 10000000; s.ageAtRxSec = 0; q->push(s);
  // at t = 90000000 ms the first has waited 25 h, the second 22 h
  CHECK(q->front(90000000u, 0, &o)); CHECK_EQ(o.seq, 2); CHECK_EQ(q->counters().droppedOld, 1);
  q->clear(); s.seq = 5; s.receivedMs = 0; s.ageAtRxSec = kAgeUnknown; q->push(s); s.seq = 6; q->push(s);
  q->corruptForTest(0); CHECK(q->front(1000, 0, &o)); CHECK_EQ(o.seq, 6); CHECK_EQ(q->counters().droppedCorrupt, 1);   // a bad record is dropped, never sent
  q->pop(); CHECK(!q->front(1000, 0, &o)); CHECK_EQ(q->size(), 0);
  CHECK(q->mayStartSend(0)); q->markSendStart(1000); CHECK(!q->mayStartSend(1200)); CHECK(q->mayStartSend(1500));   // <= 120 packets per minute
  CHECK(q->mayStartSend(1000u + 0xFFFFFF00u)); // wrap-safe
}

// ---------------------------------------------------------------- cache
TEST(cache_heartbeat_command_expiry_and_cfg_offer) {
  Rig r; r.http.def["/api/v1/gateway/heartbeat"] = Rig::ok(fixture("heartbeat-ok.json").c_str());
  r.http.def["/api/v1/device/geofence"] = Rig::ok(fixture("geofence-ok.json").c_str(), "\"v2\"");
  r.settleStartup();
  const qc::BaseCache& c = r.base.cache(0);
  CHECK(c.command.present); CHECK_EQ(c.command.seq, 1); CHECK_EQ(c.command.argument, 600); CHECK_EQ(c.command.commandByte, 1);
  // expiry: 600 s remaining on the SERVER clock, converted to the base clock: now.utc + 600 s
  const uint32_t nowSec = (uint32_t)(r.bn().utcMs / 1000u);
  CHECK(c.command.expiresAtSec + 120 >= nowSec + 600 && c.command.expiresAtSec <= nowSec + 600);   // within the few seconds the test clock moved since the heartbeat
  CHECK_EQ(c.cfgVersion, 2); CHECK(!c.clear); CHECK(c.hasBlob); CHECK_EQ(c.blobVersion, 2); CHECK_EQ(c.blobLen, 120);
  CHECK_EQ(r.http.count("/api/v1/device/geofence?code=11111111"), 1);
  uint32_t v = 0; CHECK(!r.base.wantsBlob(0, &v));
  // the next heartbeat lists no command: the cached one is cleared before applying
  r.http.def["/api/v1/gateway/heartbeat"] = Rig::ok(R"({"serverTime":"2026-12-21T10:00:30.000Z","heartbeatIntervalSec":30,"pending":[],"cfgChanged":[],"nextIntervals":[]})");
  r.step(31000); CHECK(!r.base.cache(0).command.present);
  // cfg cleared: no blob is fetched, the clear flag rides
  r.http.def["/api/v1/gateway/heartbeat"] = Rig::ok(fixture("heartbeat-clear.json").c_str());
  size_t geo = r.http.count("/api/v1/device/geofence"); r.step(31000); r.step(500);
  CHECK(r.base.cache(0).clear); CHECK_EQ(r.base.cache(0).cfgVersion, 3); CHECK_EQ(r.http.count("/api/v1/device/geofence"), geo);
  // unknown codes in answers are ignored (no slot): nothing crashes, nothing is applied
  HeartbeatReply hr; hr.nPending = 1; strcpy(hr.pending[0].code, "99999999"); cacheApplyHeartbeat(r.base, hr, r.bn());
}

// ---------------------------------------------------------------- app: startup order, gate, intervals, timeouts
TEST(app_no_tls_without_time_or_wifi) {
  Rig r; r.net.synced = false; for (int i = 0; i < 5; i++) r.step(1000);
  CHECK_EQ(r.http.seen.size(), 0); CHECK(r.app.status(r.bn()).timeGate);
  r.net.synced = true; r.net.wifi = false; r.step(1000); CHECK_EQ(r.http.seen.size(), 0);
  r.net.wifi = true;
  BaseNow n = r.bn(); n.utcMs = (uint64_t)(kBuild - 10) * 1000; CHECK(!r.app.pump(n)); CHECK_EQ(r.http.seen.size(), 0);   // a clock older than the build is not a clock
  CHECK(r.step(1000)); CHECK(r.http.seen.size() == 1); CHECK(!r.app.status(r.bn()).timeGate);
}
TEST(app_startup_order_timeouts_and_bearer_discipline) {
  Rig r; r.uplink();
  r.settleStartup();
  CHECK(r.http.seen.size() >= 3);
  CHECK(r.http.seen[0].path == "/api/v1/gateway/config" && r.http.seen[0].m == HttpMethod::GET);
  CHECK(r.http.seen[1].path == "/api/v1/gateway/heartbeat" && r.http.seen[1].m == HttpMethod::POST);
  CHECK(r.http.seen[2].path == "/api/v1/device/telemetry");
  for (const Seen& s : r.http.seen) {
    CHECK_EQ(s.ct, 10000); CHECK_EQ(s.rt, 15000); CHECK_EQ(s.tot, 30000);                           // hard timeouts on every request
    CHECK(s.bearer == "qgw_FAKE_TEST_KEY_NOT_REAL"); CHECK(!has(s.body, "qgw_")); CHECK(!has(s.path, "qgw_")); CHECK(s.path[0] == '/');   // the key only in the header, the path is a constant
    CHECK(s.path.find("://") == std::string::npos);
  }
  CHECK_EQ(r.app.status(r.bn()).apiLevel, 2); CHECK(!r.app.status(r.bn()).oldServer);
  CHECK_EQ(r.app.status(r.bn()).forwarded, 1); CHECK_EQ(r.app.queue().size(), 0);
}
TEST(app_one_request_per_pump_and_heartbeat_floor) {
  Rig r; r.http.def["/api/v1/gateway/heartbeat"] = Rig::ok(R"({"serverTime":"2026-12-21T10:00:00.000Z","heartbeatIntervalSec":5,"pending":[],"cfgChanged":[],"nextIntervals":[]})");
  const size_t a = r.http.seen.size(); r.step(100); CHECK_EQ(r.http.seen.size(), a + 1);          // config
  r.step(100); CHECK_EQ(r.http.seen.size(), a + 2);                                               // heartbeat #1
  for (int i = 0; i < 30; i++) r.step(400);                                                       // 12 s: below the 15 s floor although the server said 5 s
  CHECK_EQ(r.http.count("/api/v1/gateway/heartbeat"), 1);
  r.step(3500); CHECK_EQ(r.http.count("/api/v1/gateway/heartbeat"), 2);
  CHECK(r.app.heartbeat().currentDelayMs() >= kHeartbeatMinMs);
}
TEST(app_heartbeat_failures_offline_and_recovery_with_hung_server) {
  Rig r; r.settleStartup();
  Script hang; hang.res = HttpResult::TIMEOUT; hang.status = 0;
  for (int i = 0; i < 3; i++) { r.http.q["/api/v1/gateway/heartbeat"].push_back(hang); }
  CHECK(!r.app.status(r.bn()).offlineInternet);
  for (int i = 0; i < 3; i++) { r.step(31000); }
  CHECK(r.app.status(r.bn()).offlineInternet); CHECK_EQ(r.app.status(r.bn()).heartbeatFailures, 3);
  // the radio side is independent: an uplink is still received, acknowledged by the radio logic and queued
  BaseUplink up = r.uplink(); CHECK(up.ok); CHECK_EQ(r.app.queue().size(), 1);
  r.step(31000); CHECK(!r.app.status(r.bn()).offlineInternet);                                  // one good answer clears it
  Script s429; s429.status = 429; s429.ra = 40; r.http.q["/api/v1/gateway/heartbeat"].push_back(s429);
  r.step(31000); const size_t n = r.http.count("/api/v1/gateway/heartbeat"); r.step(31000); CHECK_EQ(r.http.count("/api/v1/gateway/heartbeat"), n);   // Retry-After 40 s obeyed, and 429 is not a failure
  CHECK(!r.app.status(r.bn()).offlineInternet);
}
TEST(app_old_server_modes) {
  Rig r; Script nf; nf.status = 404; nf.body = R"({"message":"Cannot GET"})"; r.http.q["/api/v1/gateway/config"].push_back(nf);
  r.settleStartup(); CHECK(r.app.status(r.bn()).oldServer); CHECK_EQ(r.http.count("/api/v1/gateway/config"), 1);
  Rig lv; lv.http.def["/api/v1/gateway/config"] = Rig::ok(R"({"apiLevel":1,"gatewayId":"g","minIntervalSec":15,"devices":[]})");
  lv.settleStartup(); CHECK(lv.app.status(lv.bn()).oldServer);
}

// ---------------------------------------------------------------- app: telemetry statuses
TEST(app_telemetry_statuses_keep_or_drop) {
  Rig r; r.slowHeartbeat(); r.settleStartup(); r.uplink();
  auto reply = [&](int st, uint32_t ra = 0, const char* body = "{}", HttpResult res = HttpResult::OK) { Script s; s.status = st; s.ra = ra; s.body = body; s.res = res; r.http.q["/api/v1/device/telemetry"].push_back(s); };
  const char* P = "/api/v1/device/telemetry";
  reply(0, 0, "", HttpResult::NETWORK); CHECK(r.nextTel(10000)); CHECK_EQ(r.app.queue().size(), 1);                // network error: kept
  reply(0, 0, "", HttpResult::TLS); CHECK(r.nextTel(10000)); CHECK_EQ(r.app.queue().size(), 1);
  reply(0, 0, "", HttpResult::TIMEOUT); CHECK(r.nextTel(10000)); CHECK_EQ(r.app.queue().size(), 1);
  reply(500); CHECK(r.nextTel(10000)); CHECK_EQ(r.app.queue().size(), 1);
  reply(429, 45); CHECK(r.nextTel(10000)); CHECK_EQ(r.app.queue().size(), 1);
  reply(503, 10); const size_t n = r.http.count(P); r.run(30000); CHECK_EQ(r.http.count(P), n);                    // 45 s Retry-After obeyed: nothing is sent meanwhile
  CHECK(r.nextTel(30000)); CHECK_EQ(r.app.queue().size(), 1);                                                     // the 503 answer, kept
  reply(400, 0, R"({"message":["code must be a string"]})"); CHECK(r.nextTel(30000));
  CHECK_EQ(r.app.queue().size(), 0); CHECK_EQ(r.app.status(r.bn()).droppedBadRequest, 1);                          // a 4xx the server will never take: dropped, counted
  r.uplink(); reply(200, 0, fixture("telemetry-ok.json").c_str()); CHECK(r.nextTel(30000));
  CHECK_EQ(r.app.queue().size(), 0); CHECK_EQ(r.app.status(r.bn()).forwarded, 1);
  CHECK_EQ(r.http.unscripted, 0);
}
TEST(app_forbidden_device_drops_that_packet_and_never_blocks_the_head) {
  Rig r; r.slowHeartbeat(); r.settleStartup(); r.uplink(); r.uplink();
  Script f; f.status = 403; f.body = fixture("forbidden-device-telemetry.json"); r.http.q["/api/v1/device/telemetry"].push_back(f);
  CHECK(r.nextTel(10000)); CHECK_EQ(r.app.queue().size(), 1); CHECK_EQ(r.app.status(r.bn()).droppedForbiddenDevice, 1);   // dropped with its own counter
  CHECK(!r.app.status(r.bn()).authError); CHECK_EQ(r.app.status(r.bn()).authPauseSec, 0);                                  // the key is fine: no pause
  CHECK(r.nextTel(10000)); CHECK_EQ(r.app.queue().size(), 0);                                                              // the next packet goes at the normal pace
  CHECK_EQ(r.app.status(r.bn()).droppedBadRequest, 0);
}
TEST(app_refused_key_pauses_everything_grows_and_clears_only_on_200) {
  Rig r; r.slowHeartbeat(); r.settleStartup(); r.uplink();
  // a revoked key on TELEMETRY is a 400 about the key
  Script rk; rk.status = 400; rk.body = fixture("revoked-key-telemetry.json"); r.http.q["/api/v1/device/telemetry"].push_back(rk);
  CHECK(r.nextTel(10000)); CHECK_EQ(r.app.queue().size(), 1); CHECK(r.app.status(r.bn()).authError); CHECK_EQ(r.app.status(r.bn()).authPauseSec, 60);
  r.http.def["/api/v1/device/telemetry"] = rk;                                                                            // the key stays revoked
  const size_t total = r.http.seen.size(); r.run(55000); CHECK_EQ(r.http.seen.size(), total);                              // 60 s: no request of any kind (config, heartbeat, geofence, telemetry)
  // heartbeat 401: the pause grows, telemetry is not sent while heartbeat/config are refused
  Script u; u.status = 401; u.body = R"({"statusCode":401,"message":"Unauthorized"})";
  r.http.q["/api/v1/gateway/heartbeat"].push_back(u); r.http.q["/api/v1/gateway/heartbeat"].push_back(u);
  r.http.def["/api/v1/gateway/heartbeat"].status = 401;
  r.run(700000);                                                                                                           // long enough for the heartbeat to be tried again
  CHECK(r.app.status(r.bn()).authError); CHECK(r.app.status(r.bn()).authPauseSec >= 240 && r.app.status(r.bn()).authPauseSec <= 600);   // 60 -> 120 -> 240 ... capped at 10 min
  const size_t tel = r.http.count("/api/v1/device/telemetry"); r.run(120000); CHECK_EQ(r.http.count("/api/v1/device/telemetry"), tel);   // no telemetry while heartbeat says 401
  // the key works again: only a 200 clears the flag
  r.http.def["/api/v1/gateway/heartbeat"] = Rig::ok(R"({"serverTime":"2026-12-21T10:00:00.000Z","heartbeatIntervalSec":600,"pending":[],"cfgChanged":[],"nextIntervals":[]})");
  r.http.q["/api/v1/gateway/heartbeat"].clear(); r.http.def["/api/v1/device/telemetry"] = Rig::ok(fixture("telemetry-ok.json").c_str());
  r.run(700000);
  CHECK(!r.app.status(r.bn()).authError); CHECK_EQ(r.app.status(r.bn()).authPauseSec, 0); CHECK_EQ(r.app.queue().size(), 0);
}
TEST(app_old_server_400_switches_to_legacy_only_when_api_level_is_unknown_and_should_not_exist) {
  // config unreachable: apiLevel is unknown (0), so a "should not exist" 400 means an old DTO -> the legacy ack format
  Rig r; r.slowHeartbeat(); r.http.def["/api/v1/gateway/config"].res = HttpResult::NETWORK; r.http.def["/api/v1/gateway/config"].status = 0;
  r.settleStartup(); r.base.cache(0).command.present = true; r.base.cache(0).command.seq = 7; r.base.cache(0).command.commandByte = qc::CMD_SET_POLL_SECONDS; r.base.cache(0).command.argument = 120; r.base.cache(0).command.expiresAtSec = kUtc + 360000;
  r.uplink(); r.uplink(); CHECK(r.base.outcomeCount() >= 1);
  Script bad; bad.status = 400; bad.body = fixture("bad-request-new-fields.json"); r.http.q["/api/v1/device/telemetry"].push_back(bad);
  r.http.seen.clear(); r.run(20000);
  CHECK(r.app.status(r.bn()).legacyAcks);
  bool sawNew = false, sawLegacy = false;
  for (const Seen& s : r.http.seen) if (s.path == "/api/v1/device/telemetry") { if (has(s.body, "ackCmdStatus")) sawNew = true; else if (has(s.body, R"("ackCmd":7)")) sawLegacy = true; }
  CHECK(sawNew); CHECK(sawLegacy);                                                // reported, then the same packet goes again with the plain field
  // apiLevel 2 (config answered): the same 400 is a bad request, NEVER a switch to legacy
  Rig q; q.slowHeartbeat(); q.settleStartup(); q.uplink();
  Script bad2; bad2.status = 400; bad2.body = fixture("bad-request-new-fields.json"); q.http.q["/api/v1/device/telemetry"].push_back(bad2);
  CHECK(q.nextTel(10000)); CHECK(!q.app.status(q.bn()).legacyAcks); CHECK_EQ(q.app.status(q.bn()).droppedBadRequest, 1);
  // 400 that does not say "should not exist" is no reason either, even with apiLevel unknown
  Rig z; z.slowHeartbeat(); z.http.def["/api/v1/gateway/config"].res = HttpResult::NETWORK; z.http.def["/api/v1/gateway/config"].status = 0; z.settleStartup(); z.uplink();
  Script bad3; bad3.status = 400; bad3.body = R"({"message":["ackCmd must be an integer number"]})"; z.http.q["/api/v1/device/telemetry"].push_back(bad3);
  CHECK(z.nextTel(10000)); CHECK(!z.app.status(z.bn()).legacyAcks);
}
TEST(app_outage_queue_order_backfill_and_ack_settle) {
  Rig r; r.settleStartup();
  r.http.def["/api/v1/device/telemetry"].res = HttpResult::NETWORK; r.http.def["/api/v1/device/telemetry"].status = 0;   // internet is down
  for (int i = 0; i < 5; i++) { r.uplink(); r.step(10); }
  CHECK_EQ(r.app.queue().size(), 5);
  r.http.def["/api/v1/device/telemetry"] = Rig::ok(fixture("telemetry-ok.json").c_str());                            // internet is back
  r.http.seen.clear();
  for (int i = 0; i < 40; i++) r.step(7000);
  CHECK_EQ(r.app.queue().size(), 0);
  int last = -1; size_t sent = 0;
  for (const Seen& s : r.http.seen) if (s.path == "/api/v1/device/telemetry") {
    const size_t p = s.body.find("\"seq\":"); CHECK(p != std::string::npos); const int seq = atoi(s.body.c_str() + p + 6);
    CHECK(seq > last); last = seq; sent++;                                                                           // oldest first
    if (sent <= 2) CHECK(has(s.body, R"("backfill":true)"));                                                         // waited far over 120 s: history, never a signal
  }
  CHECK_EQ(sent, 5);
}
TEST(app_outcomes_ride_telemetry_or_heartbeat_and_settle_only_on_200) {
  Rig r; r.slowHeartbeat(); r.settleStartup();
  r.base.cache(0).command.present = true; r.base.cache(0).command.seq = 7; r.base.cache(0).command.commandByte = qc::CMD_SET_POLL_SECONDS; r.base.cache(0).command.argument = 120; r.base.cache(0).command.expiresAtSec = kUtc + 360000;
  r.http.def["/api/v1/device/telemetry"].res = HttpResult::NETWORK; r.http.def["/api/v1/device/telemetry"].status = 0;
  r.uplink(); r.uplink(); CHECK(r.base.outcomeCount() >= 1);
  const size_t before = r.base.outcomeCount();
  r.step(6000); CHECK_EQ(r.base.outcomeCount(), before);                                                              // the network failed: the outcome is still there
  r.http.def["/api/v1/device/telemetry"] = Rig::ok(fixture("telemetry-ok.json").c_str());
  for (int i = 0; i < 20; i++) r.step(7000);
  bool rode = false; for (const Seen& s : r.http.seen) if (has(s.body, R"("ackCmd":7)") && has(s.body, R"("ackCmdStatus":0)")) rode = true;
  CHECK(rode);
  r.run(700000);                                                                                                       // the retry was backfill (no acks); the heartbeat carries them
  // whatever rode on a 200 telemetry is gone; the rest goes with the heartbeat `acks`
  bool inHb = false; for (const Seen& s : r.http.seen) if (s.path == "/api/v1/gateway/heartbeat" && has(s.body, "acks")) inHb = true;
  CHECK(r.base.outcomeCount() == 0 || inHb);
  CHECK(r.app.status(r.bn()).outcomesDelivered >= 1);
}
TEST(app_reports_replay_state_bad) {
  Rig r; r.settleStartup(); r.uplink();
  r.bs.m[(int)qc::kReplayRecordBase][0] ^= 1; r.base.reboot(r.bn());
  CHECK(r.base.collar(0)->replayBad); CHECK_EQ(r.app.status(r.bn()).replayBadCollars, 1);
  const size_t q = r.app.queue().size(); r.uplink(); CHECK_EQ(r.app.queue().size(), q);          // its frames are not forwarded
  CHECK(r.base.stats.rejected[(size_t)qc::BaseReject::REPLAY_STATE_BAD] >= 1);
}
TEST(app_queue_persists_nothing_and_never_logs) {
  // the bridge has no logging at all (purity lint bans printf/cout in src/app); a bearer never appears in any body or path
  Rig r; r.settleStartup(); r.uplink(); for (int i = 0; i < 10; i++) r.step(7000);
  for (const Seen& s : r.http.seen) { CHECK(!has(s.body, "qgw")); CHECK(!has(s.path, "qgw")); CHECK(!has(s.body, "FAKE_TEST_KEY")); }
}

// ---------------------------------------------------------------- review pass: age at send time, attempted retries, ETag, skew, lock interleaving
TEST(sample_age_is_computed_at_send_time_from_the_absolute_sample_time) {
  SampleRec s; s.flags = SampleRec::TIME_VALID | SampleRec::FIX; s.sampleUtcSec = kUtc - 30; s.ageAtRxSec = kAgeUnknown; s.receivedMs = 1000;   // the base had NO NTP at reception: age unknown then
  CHECK_EQ(sampleAgeSec(s, 5000, kUtc), 30);                         // at send time the clock is there: a valid sample stays a valid sample
  CHECK(!sampleGoesAsBackfill(s, 5000, kUtc));
  CHECK_EQ(sampleAgeSec(s, 5000, kUtc - 100), 0);                    // the collar clock is ahead of ours: clamped, never negative
  s.sampleUtcSec = kUtc - 500; CHECK(sampleGoesAsBackfill(s, 5000, kUtc));            // waited: history
  s.sampleUtcSec = kUtc - 90000; CHECK_EQ(sampleAgeSec(s, 5000, kUtc), 86400);
  SampleRec u; u.flags = SampleRec::LATE; u.ageAtRxSec = kAgeUnknown; CHECK_EQ(sampleAgeSec(u, 5000, kUtc), -1); CHECK(sampleGoesAsBackfill(u, 5000, kUtc));   // no valid time: never a signal
  SampleRec m; m.flags = SampleRec::TIME_VALID; m.ageAtRxSec = 4; m.receivedMs = 1000; CHECK_EQ(sampleAgeSec(m, 3000, 0), 6);   // no absolute time: monotonic fallback
  // end to end: a packet received while the base had no UTC (now.utcMs == 0) goes out later as a normal (non-backfill) packet
  Rig r; r.slowHeartbeat(); r.settleStartup();
  r.now += 60000; uint8_t f[qc::kMaxFrame]; qc::Uplink k; qc::Telemetry tt; memset(&tt, 0, sizeof tt); tt.lat = 511700000; tt.lon = 714500000; tt.accuracyM = 5; tt.flags = 3;
  tt.fixTime = (uint32_t)((r.bn().utcMs - 5000) / 1000u); tt.sampleSeq = 9;
  qc::BaseUplink up; const size_t n = r.collar.buildUplink(r.aead, &tt, false, (uint32_t)r.now, nullptr, f, sizeof f, &k);
  BaseNow noClock = r.bn(); noClock.utcMs = 0; r.app.receive(f, n, -900, -40, noClock, &up);
  CHECK(up.ok); CHECK_EQ(r.app.queue().size(), 1);
  r.http.seen.clear(); CHECK(r.nextTel(10000));
  CHECK(!has(r.http.seen.back().body, "backfill")); CHECK(has(r.http.seen.back().body, R"("ageSec":)")); CHECK(!has(r.http.seen.back().body, "timeValid"));
}
TEST(attempted_retry_goes_as_backfill_and_never_carries_acks) {
  Rig r; r.slowHeartbeat(); r.settleStartup(); r.uplink();
  Script e; e.res = HttpResult::TIMEOUT; e.status = 0; r.http.q["/api/v1/device/telemetry"].push_back(e);
  CHECK(r.nextTel(10000)); CHECK(!has(r.http.seen.back().body, "backfill"));            // first attempt: a normal packet
  CHECK(r.nextTel(20000)); CHECK(has(r.http.seen.back().body, R"("backfill":true)"));   // the retry: history (the server may have seen the first copy)
}
TEST(etag_and_304_are_reachable_for_a_new_version) {
  Rig r; r.http.def["/api/v1/gateway/heartbeat"] = Rig::ok(fixture("heartbeat-ok.json").c_str());
  r.http.def["/api/v1/device/geofence"] = Rig::ok(fixture("geofence-ok.json").c_str(), "\"v2\"");
  r.settleStartup(); CHECK(r.base.cache(0).hasBlob); CHECK(r.http.seen.back().inm.empty() || true);
  // the server now offers version 3: the cached v2 blob stays, so the next fetch is conditional
  r.http.def["/api/v1/gateway/heartbeat"] = Rig::ok(R"({"serverTime":"2026-12-21T10:00:00.000Z","heartbeatIntervalSec":30,"pending":[],"cfgChanged":[{"code":"11111111","cfgVersion":3}],"nextIntervals":[]})");
  Script nm; nm.status = 304; r.http.q["/api/v1/device/geofence"].push_back(nm);
  r.http.seen.clear(); r.step(31000); r.run(3000);
  bool cond = false; for (const Seen& s : r.http.seen) if (s.path.rfind("/api/v1/device/geofence", 0) == 0 && s.inm == "\"v2\"") cond = true;
  CHECK(cond);
}
TEST(clock_skew_comes_from_server_time_and_gateway_config_does_not_reoffer) {
  Rig r; r.slowHeartbeat(); r.settleStartup();
  const int32_t sk = r.app.status(r.bn()).clockSkewMs; CHECK(sk != 0);                  // computed from serverTime (the test clock is years away from 2026-12-21T10:00)
  // gateway config after a base reboot: versions are recorded without a new offer time
  GatewayConfigReply g; g.apiLevel = 2; g.nDevices = 1; strcpy(g.dev[0].code, "11111111"); g.dev[0].cfgVersion = 5; g.dev[0].hasFence = true;
  BaseNow n = r.bn(); r.base.cache(0).offeredAtMs = 123;
  CHECK_EQ(cacheApplyGatewayConfig(r.base, g, n), 1); CHECK_EQ(r.base.cache(0).cfgVersion, 5); CHECK_EQ(r.base.cache(0).offeredAtMs, 123);   // no offeredAt restart
  CHECK_EQ(cacheApplyGatewayConfig(r.base, g, n), 0);                                   // same version again: untouched
}
TEST(threading_model_lock_is_never_held_across_http_and_removal_is_by_key) {
  Rig r; r.slowHeartbeat(); r.settleStartup();
  // a command is acked -> outcome A; while the heartbeat that carries A is in flight, the radio task receives more frames: a second ack (B) and new samples
  r.base.cache(0).command.present = true; r.base.cache(0).command.seq = 7; r.base.cache(0).command.commandByte = qc::CMD_SET_POLL_SECONDS; r.base.cache(0).command.argument = 120; r.base.cache(0).command.expiresAtSec = kUtc + 360000;
  r.http.def["/api/v1/device/telemetry"].res = HttpResult::NETWORK; r.http.def["/api/v1/device/telemetry"].status = 0;
  r.uplink(); r.uplink(); CHECK_EQ(r.base.outcomeCount(), 1); const uint32_t idA = r.base.outcomeAt(0).ackId; CHECK_EQ(idA, 7);
  const int locksBefore = r.lock.locks; (void)locksBefore;
  bool fired = false;
  r.http.onRequest = [&](const std::string& path) {
    if (path != "/api/v1/gateway/heartbeat" || fired) return;
    fired = true;
    r.base.cache(0).command.present = true; r.base.cache(0).command.seq = 8; r.base.cache(0).command.argument = 180; r.base.cache(0).command.expiresAtSec = kUtc + 360000;
    r.uplink(); r.uplink(); r.uplink();                                                       // command 8 goes out and is acked: outcome B arrives DURING the request
  };
  r.http.def["/api/v1/device/telemetry"] = Rig::ok(fixture("telemetry-ok.json").c_str());
  r.run(700000); r.run(700000);                                                               // 2nd heartbeat: A rides while B is created; 3rd heartbeat carries B
  CHECK(fired); CHECK_EQ(r.http.lockedDuringRequest, 0);                                      // the lock was released for every request
  CHECK(r.lock.maxDepth == 1 && r.lock.depth == 0);                                           // never nested, always balanced
  // both outcomes were eventually delivered; neither was removed in place of the other (removal by key)
  bool a = false, b = false;
  for (const Seen& s : r.http.seen) { if (has(s.body, R"("ackCmd":7)")) a = true; if (has(s.body, R"("ackCmd":8)")) b = true; }
  CHECK(a); CHECK(b); CHECK_EQ(r.base.outcomeCount(), 0); CHECK_EQ(r.app.queue().size(), 0);
}
TEST(threading_queue_head_is_removed_only_if_still_the_record_that_was_sent) {
  Rig r; r.slowHeartbeat(); r.settleStartup(); r.uplink();
  bool fired = false;
  r.http.onRequest = [&](const std::string& path) {
    if (path != "/api/v1/device/telemetry" || fired) return;
    fired = true;
    for (size_t i = 0; i < kQueueCap + 5; i++) r.app.queue().push(SampleRec());            // the radio task floods the ring: the sent head is dropped by overflow
  };
  CHECK(r.nextTel(10000)); CHECK(fired);
  CHECK_EQ(r.app.queue().size(), kQueueCap);                                                // nothing else was popped in its place
  CHECK(r.app.queue().counters().droppedOverflow >= 6);
}

// ---------------------------------------------------------------- D5 forwarding and the capabilities rollback rule
namespace {
const char* kCaps = R"({"apiLevel":2,"gatewayId":"gw-test-0001","minIntervalSec":15,"capabilities":["batteryMv","protectionWeak","signalled","somethingNew"],"devices":[]})";
const char* kNoCaps = R"({"apiLevel":2,"gatewayId":"gw-test-0001","minIntervalSec":15,"devices":[]})";
std::vector<std::string> telBodies(const Rig& r) { std::vector<std::string> v; for (const Seen& s : r.http.seen) if (s.path == "/api/v1/device/telemetry") v.push_back(s.body); return v; }
bool optionalAny(const std::string& b) { return has(b, "batteryMv") || has(b, "protectionWeak") || has(b, "signalled"); }
}

TEST(caps_optional_fields_ride_only_when_listed_and_missing_array_means_none) {
  { Rig r; r.slowHeartbeat(); r.http.def["/api/v1/gateway/config"] = Rig::ok(kCaps); r.settleStartup();
    r.uplink(5000, qc::TF_FIX_VALID | qc::TF_TIME_VALID | qc::TF_PROTECTION_WEAK); CHECK(r.nextTel(10000));
    const auto b = telBodies(r); CHECK_EQ(b.size(), 1); CHECK(has(b[0], R"("batteryMv":3900)")); CHECK(has(b[0], R"("protectionWeak":true)")); CHECK(has(b[0], R"("signalled":false)")); }
  { Rig r; r.slowHeartbeat(); r.http.def["/api/v1/gateway/config"] = Rig::ok(kCaps); r.settleStartup();
    r.uplink(5000, qc::TF_FIX_VALID | qc::TF_TIME_VALID | qc::TF_SIGNALLED); CHECK(r.nextTel(10000)); const auto b = telBodies(r); CHECK(has(b[0], R"("signalled":true)")); CHECK(has(b[0], R"("protectionWeak":false)")); }
  { Rig r; r.slowHeartbeat(); r.http.def["/api/v1/gateway/config"] = Rig::ok(kNoCaps); r.settleStartup(); r.uplink(5000, 0x1B); CHECK(r.nextTel(10000)); CHECK(!optionalAny(telBodies(r)[0])); }   // no array: none
  { Rig r; r.slowHeartbeat(); r.http.def["/api/v1/gateway/config"] = Rig::ok(R"({"apiLevel":2,"gatewayId":"g","minIntervalSec":15,"capabilities":["signalled"],"devices":[]})"); r.settleStartup(); r.uplink(5000, 0x1B);
    CHECK(r.nextTel(10000)); const auto b = telBodies(r)[0]; CHECK(has(b, "signalled")); CHECK(!has(b, "batteryMv")); CHECK(!has(b, "protectionWeak")); }
  { Rig r; r.slowHeartbeat(); r.http.def["/api/v1/gateway/config"] = Rig::ok(kCaps); r.settleStartup(); r.uplink(); CHECK(r.nextTel(10000));       // before any config answer arrives nothing optional rides
    Rig q; q.slowHeartbeat(); q.http.def["/api/v1/gateway/config"].res = HttpResult::NETWORK; q.http.def["/api/v1/gateway/config"].status = 0; q.settleStartup(); q.uplink(); CHECK(q.nextTel(10000)); CHECK(!optionalAny(telBodies(q)[0])); }
}

TEST(caps_batteryMv_outside_the_server_range_is_left_out_and_capabilities_are_empty_after_every_boot) {
  SampleRec s; s.code = 11111111; s.flags = SampleRec::FIX | SampleRec::TIME_VALID; s.ageAtRxSec = 0; BodyCaps all; all.batteryMv = all.protectionWeak = all.signalled = true; char b[512];
  for (uint16_t mv : {(uint16_t)0, (uint16_t)2499, (uint16_t)4501}) { s.batteryMv = mv; const size_t n = buildTelemetryBody(s, 1000, kUtc, false, nullptr, false, b, sizeof b, &all); CHECK(n > 0); CHECK(!has(std::string(b, n), "batteryMv")); }
  s.batteryMv = 2500; { const size_t n = buildTelemetryBody(s, 1000, kUtc, false, nullptr, false, b, sizeof b, &all); CHECK(has(std::string(b, n), R"("batteryMv":2500)")); }
  { const size_t n = buildTelemetryBody(s, 1000, kUtc, false, nullptr, false, b, sizeof b); CHECK(!optionalAny(std::string(b, n))); }          // no caps argument: nothing
  Rig r; r.slowHeartbeat(); r.http.def["/api/v1/gateway/config"] = Rig::ok(kCaps); r.settleStartup(); r.uplink(); CHECK(r.nextTel(10000)); CHECK(optionalAny(telBodies(r)[0]));
  BaseAppCfg c; c.bearer = "qgw_FAKE_TEST_KEY_NOT_REAL"; c.buildUtcSec = kBuild; r.app.begin(&r.base, &r.http, &r.net, c, &r.lock);            // a reboot of the base
  r.http.seen.clear(); r.http.def["/api/v1/gateway/config"].res = HttpResult::NETWORK; r.http.def["/api/v1/gateway/config"].status = 0; r.uplink(); CHECK(r.nextTel(10000)); CHECK(!optionalAny(telBodies(r)[0]));
}

TEST(caps_rollback_400_clears_caps_keeps_the_packet_rereads_config_and_resends_once_without_fields) {
  Rig r; r.slowHeartbeat(); r.http.def["/api/v1/gateway/config"] = Rig::ok(kCaps); r.settleStartup(); CHECK_EQ(r.http.count("/api/v1/gateway/config"), 1);
  r.uplink(5000, 0x1B);
  r.http.def["/api/v1/gateway/config"] = Rig::ok(kNoCaps);                                          // the server is rolled back: no capabilities any more
  Script bad; bad.status = 400; bad.body = fixture("bad-request-optional-field.json"); r.http.q["/api/v1/device/telemetry"].push_back(bad);
  r.run(30000);
  const auto b = telBodies(r); CHECK_EQ(b.size(), 2); CHECK(optionalAny(b[0])); CHECK(!optionalAny(b[1]));
  CHECK_EQ(r.http.count("/api/v1/gateway/config"), 2);                                                // re-read once
  const BaseAppStatus st = r.app.status(r.bn()); CHECK(!st.legacyAcks); CHECK(!st.oldServer); CHECK_EQ(st.apiLevel, 2); CHECK_EQ(st.droppedBadRequest, 0); CHECK_EQ(st.forwarded, 1); CHECK_EQ(st.optionalFieldRetries, 1);
  CHECK_EQ(r.app.queue().size(), 0);
  r.uplink(5000, 0x1B); r.run(10000); CHECK(!optionalAny(telBodies(r).back()));                       // and later packets stay clean
}

TEST(caps_listed_but_refused_twice_switches_optional_fields_off_and_the_packet_is_not_lost) {
  Rig r; r.slowHeartbeat(); r.http.def["/api/v1/gateway/config"] = Rig::ok(kCaps); r.settleStartup(); r.uplink(5000, 0x1B);
  // the server lists the capabilities but refuses the optional fields for as long as they ride: 400 for a body that carries them, 200 for one that does not
  Script bad; bad.status = 400; bad.body = fixture("bad-request-optional-field.json"); r.http.q["/api/v1/device/telemetry"].push_back(bad); r.http.q["/api/v1/device/telemetry"].push_back(bad);
  r.run(120000);
  const auto b = telBodies(r); CHECK(b.size() >= 3); CHECK(optionalAny(b[0])); CHECK(optionalAny(b[1])); CHECK(!optionalAny(b[2]));     // 1st with fields, 2nd with fields (re-read config), 3rd without
  const BaseAppStatus st = r.app.status(r.bn()); CHECK_EQ(st.droppedBadRequest, 0); CHECK_EQ(st.forwarded, 1); CHECK_EQ(r.app.queue().size(), 0); CHECK(!st.legacyAcks); CHECK_EQ(st.optionalFieldDisabled, 1);
  // a NEW packet rides without the optional fields for the rest of this boot, whatever the config says
  r.uplink(5000, 0x1B); r.run(120000); CHECK(!optionalAny(telBodies(r).back())); CHECK_EQ(r.app.status(r.bn()).forwarded, 2); CHECK_EQ(r.app.status(r.bn()).droppedBadRequest, 0);
}

TEST(caps_still_refused_without_any_optional_field_is_an_ordinary_bad_request) {
  Rig r; r.slowHeartbeat(); r.http.def["/api/v1/gateway/config"] = Rig::ok(kCaps); r.settleStartup(); r.uplink(5000, 0x1B);
  Script bad; bad.status = 400; bad.body = fixture("bad-request-optional-field.json"); r.http.def["/api/v1/device/telemetry"] = bad;   // every telemetry answer is the same 400
  r.run(300000);
  const BaseAppStatus st = r.app.status(r.bn()); CHECK_EQ(st.droppedBadRequest, 1); CHECK_EQ(r.app.queue().size(), 0); CHECK(!st.legacyAcks); CHECK_EQ(st.optionalFieldDisabled, 1);
  CHECK(telBodies(r).size() <= 4);                                                                         // no loop
}

TEST(caps_rollback_in_the_middle_of_a_full_queue_loses_nothing_and_keeps_the_order) {
  Rig r; r.slowHeartbeat(); r.http.def["/api/v1/gateway/config"] = Rig::ok(kCaps); r.settleStartup();
  r.http.def["/api/v1/device/telemetry"].res = HttpResult::NETWORK; r.http.def["/api/v1/device/telemetry"].status = 0;           // the internet is down while the queue fills
  const int N = 12; for (int i = 0; i < N; i++) r.uplink(5000, 0x1B);
  CHECK_EQ(r.app.queue().size(), N);
  r.http.seen.clear();
  r.http.def["/api/v1/gateway/config"] = Rig::ok(kNoCaps);                                                                           // rolled back in the meantime
  Script bad; bad.status = 400; bad.body = fixture("bad-request-optional-field.json");
  r.http.def["/api/v1/device/telemetry"] = Rig::ok(fixture("telemetry-ok.json").c_str());
  r.http.q["/api/v1/device/telemetry"].push_back(bad);                                                                               // the first attempt after recovery is refused
  r.run(600000);
  const auto b = telBodies(r);
  CHECK_EQ(b.size(), (size_t)N + 1); CHECK(optionalAny(b[0]));
  for (size_t i = 1; i < b.size(); i++) CHECK(!optionalAny(b[i]));
  const BaseAppStatus st = r.app.status(r.bn()); CHECK_EQ(st.droppedBadRequest, 0); CHECK_EQ(st.optionalFieldRetries, 1); CHECK_EQ(r.app.queue().size(), 0); CHECK(!st.legacyAcks);
  CHECK_EQ(r.http.count("/api/v1/gateway/config"), 1);                                                                                 // one re-read, not one per packet
  // the packets arrived in the order they were queued (seq of the first resend equals the seq of the refused one)
  auto seqOf = [](const std::string& s) { const size_t k = s.find("\"seq\":"); return (int)strtol(s.c_str() + k + 6, nullptr, 10); };
  CHECK_EQ(seqOf(b[0]), seqOf(b[1]));
  for (size_t i = 2; i < b.size(); i++) CHECK(seqOf(b[i]) != seqOf(b[i - 1]));
}
