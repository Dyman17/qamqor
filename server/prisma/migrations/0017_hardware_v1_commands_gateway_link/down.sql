-- Manual rollback of 0017 (Prisma has no automatic down migrations; prisma ignores this file).
-- Branch hardware-v1, never applied anywhere yet. Everything 0017 adds is new or nullable.
-- The five AlertType values are NOT removed: PostgreSQL cannot drop an enum value, and an unused value is harmless.
-- Delete the alerts that use them first if the old application must not see them:
--   DELETE FROM "alerts" WHERE "type"::text IN ('GATEWAY_OFFLINE','GATEWAY_RESTORED','COLLAR_AUTONOMOUS','CONFIG_STALE','BATTERY_LOW');
DROP INDEX IF EXISTS "device_commands_status_expiresAt_idx";
DROP INDEX IF EXISTS "device_commands_deviceId_seq_key";
ALTER TABLE "gateways" ALTER COLUMN "minIntervalSec" SET DEFAULT 30;
ALTER TABLE "gateways"
  DROP COLUMN "backhaul", DROP COLUMN "backhaulRssi", DROP COLUMN "clockSkewMs", DROP COLUMN "firmwareVersion",
  DROP COLUMN "heard", DROP COLUMN "lastHeartbeatAt", DROP COLUMN "offlineSince", DROP COLUMN "outages", DROP COLUMN "queueDepth",
  DROP COLUMN "restoredAt", DROP COLUMN "unknownHeard", DROP COLUMN "uptimeSec";
ALTER TABLE "device_commands" DROP COLUMN "ackedAt", DROP COLUMN "expiresAt", DROP COLUMN "sentAt", DROP COLUMN "seq";
ALTER TABLE "devices" DROP COLUMN "cfgVersionAt", DROP COLUMN "cmdSeqCounter", DROP COLUMN "lastIssuedIntervalSec", DROP COLUMN "pollSecOverride";
DROP TYPE IF EXISTS "Backhaul";
