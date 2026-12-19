-- CreateIndex (CONCURRENTLY: writes to "telemetry" are not blocked) for the retention cleanup (oldest rows first). Exactly one
-- statement in this file: PostgreSQL refuses CREATE INDEX CONCURRENTLY inside a transaction block (see 0018).
-- If it is interrupted an INVALID index stays behind: DROP INDEX "telemetry_timestamp_idx" and run it again.
CREATE INDEX CONCURRENTLY "telemetry_timestamp_idx" ON "telemetry"("timestamp");
