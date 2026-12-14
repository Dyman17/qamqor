-- CreateEnum
CREATE TYPE "Backhaul" AS ENUM ('CELL', 'WIFI', 'ETHERNET', 'UNKNOWN');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AlertType" ADD VALUE 'GATEWAY_OFFLINE';
ALTER TYPE "AlertType" ADD VALUE 'GATEWAY_RESTORED';
ALTER TYPE "AlertType" ADD VALUE 'COLLAR_AUTONOMOUS';
ALTER TYPE "AlertType" ADD VALUE 'CONFIG_STALE';
ALTER TYPE "AlertType" ADD VALUE 'BATTERY_LOW';

-- AlterTable
ALTER TABLE "devices" ADD COLUMN     "cfgVersionAt" TIMESTAMP(3),
ADD COLUMN     "cmdSeqCounter" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "lastIssuedIntervalSec" INTEGER,
ADD COLUMN     "pollSecOverride" INTEGER;

-- AlterTable
ALTER TABLE "device_commands" ADD COLUMN     "ackedAt" TIMESTAMP(3),
ADD COLUMN     "expiresAt" TIMESTAMP(3),
ADD COLUMN     "sentAt" TIMESTAMP(3),
ADD COLUMN     "seq" BIGINT;

-- AlterTable
ALTER TABLE "gateways" ADD COLUMN     "backhaul" "Backhaul",
ADD COLUMN     "backhaulRssi" INTEGER,
ADD COLUMN     "clockSkewMs" INTEGER,
ADD COLUMN     "firmwareVersion" TEXT,
ADD COLUMN     "heard" JSONB,
ADD COLUMN     "lastHeartbeatAt" TIMESTAMP(3),
ADD COLUMN     "offlineSince" TIMESTAMP(3),
ADD COLUMN     "outages" JSONB,
ADD COLUMN     "queueDepth" INTEGER,
ADD COLUMN     "restoredAt" TIMESTAMP(3),
ADD COLUMN     "unknownHeard" JSONB,
ADD COLUMN     "uptimeSec" INTEGER,
ALTER COLUMN "minIntervalSec" SET DEFAULT 60;

-- CreateIndex
CREATE UNIQUE INDEX "device_commands_deviceId_seq_key" ON "device_commands"("deviceId", "seq");

-- CreateIndex: expireDue() looks for QUEUED / SENT radio commands past their TTL without a device filter (the offline
-- watcher). "device_commands" is a small table, a plain CREATE INDEX is fine here.
CREATE INDEX "device_commands_status_expiresAt_idx" ON "device_commands"("status", "expiresAt");
