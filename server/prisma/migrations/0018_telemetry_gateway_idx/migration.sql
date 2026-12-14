-- CreateIndex (CONCURRENTLY: writes to "telemetry" are not blocked). Exactly one statement in this file: PostgreSQL refuses
-- CREATE INDEX CONCURRENTLY inside a transaction block, and a multi-statement script sent by Prisma is one implicit transaction.
-- If it is interrupted an INVALID index stays behind: DROP INDEX "telemetry_gatewayId_timestamp_idx" and run it again.
CREATE INDEX CONCURRENTLY "telemetry_gatewayId_timestamp_idx" ON "telemetry"("gatewayId", "timestamp" DESC);
