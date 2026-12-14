-- Manual rollback of 0016 (Prisma has no automatic down migrations; prisma ignores this file).
-- Branch hardware-v1, never applied anywhere yet. Run the down.sql of 0020, 0019, 0018 (and 0017) first; they only touch what 0016 left to them. Everything 0016 adds is new or nullable, so dropping it loses only the new data.
ALTER TABLE "telemetry" DROP CONSTRAINT IF EXISTS "telemetry_gatewayId_fkey";
DROP INDEX IF EXISTS "telemetry_deviceId_bootId_seq_key";
DROP INDEX IF EXISTS "telemetry_gatewayId_timestamp_idx";
DROP TABLE IF EXISTS "gateways";
ALTER TABLE "telemetry"
  DROP COLUMN "activity", DROP COLUMN "ageSec", DROP COLUMN "autonomous", DROP COLUMN "backfill", DROP COLUMN "batteryMv",
  DROP COLUMN "bootId", DROP COLUMN "cfgVersion", DROP COLUMN "claimedAt", DROP COLUMN "events", DROP COLUMN "gatewayId", DROP COLUMN "motionState",
  DROP COLUMN "processedAt", DROP COLUMN "rssi", DROP COLUMN "seq", DROP COLUMN "snr", DROP COLUMN "temperatureC", DROP COLUMN "transport";
ALTER TABLE "geofences" DROP COLUMN "revision";
ALTER TABLE "devices"
  DROP COLUMN "autonomousSignals", DROP COLUMN "autonomousSince", DROP COLUMN "cfgAckAt", DROP COLUMN "cfgAckVersion",
  DROP COLUMN "cfgBlobHash", DROP COLUMN "cfgValidUntil", DROP COLUMN "cfgVersion", DROP COLUMN "lastActivity",
  DROP COLUMN "lastBatteryMv", DROP COLUMN "lastBootId", DROP COLUMN "lastGatewayId", DROP COLUMN "lastRssi",
  DROP COLUMN "lastSeq", DROP COLUMN "lastSnr", DROP COLUMN "lastTemperatureC", DROP COLUMN "lastTransport";
DROP TYPE IF EXISTS "Transport";
