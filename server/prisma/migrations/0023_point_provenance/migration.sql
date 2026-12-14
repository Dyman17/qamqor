-- Additive: origin of a stored position. Nullable, no default: rows written before this migration stay null (unknown, never guessed).
ALTER TABLE "telemetry" ADD COLUMN "pointSource" TEXT;
ALTER TABLE "telemetry" ADD COLUMN "timeReliable" BOOLEAN;
ALTER TABLE "telemetry" ADD COLUMN "segmentId" TEXT;
