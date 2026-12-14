-- Manual rollback of 0023 (prisma ignores this file). Only the origin fields are lost.
ALTER TABLE "telemetry" DROP COLUMN IF EXISTS "segmentId";
ALTER TABLE "telemetry" DROP COLUMN IF EXISTS "timeReliable";
ALTER TABLE "telemetry" DROP COLUMN IF EXISTS "pointSource";
