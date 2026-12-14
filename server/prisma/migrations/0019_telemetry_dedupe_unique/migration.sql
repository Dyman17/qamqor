-- CreateIndex: the (deviceId, bootId, seq) dedupe key, built CONCURRENTLY (see 0018: one statement per file).
-- NULL bootId / seq (every legacy row) never collide. If it is interrupted an INVALID index stays behind:
-- DROP INDEX "telemetry_deviceId_bootId_seq_key" and run it again.
CREATE UNIQUE INDEX CONCURRENTLY "telemetry_deviceId_bootId_seq_key" ON "telemetry"("deviceId", "bootId", "seq");
