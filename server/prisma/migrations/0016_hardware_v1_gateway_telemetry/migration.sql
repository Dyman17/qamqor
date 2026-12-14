-- CreateEnum
CREATE TYPE "Transport" AS ENUM ('WIFI', 'LORA', 'CELL');

-- AlterTable
ALTER TABLE "devices" ADD COLUMN     "autonomousSignals" BOOLEAN,
ADD COLUMN     "autonomousSince" TIMESTAMP(3),
ADD COLUMN     "cfgAckAt" TIMESTAMP(3),
ADD COLUMN     "cfgAckVersion" BIGINT,
ADD COLUMN     "cfgBlobHash" TEXT,
ADD COLUMN     "cfgValidUntil" BIGINT,
ADD COLUMN     "cfgVersion" BIGINT,
ADD COLUMN     "lastActivity" INTEGER,
ADD COLUMN     "lastBatteryMv" INTEGER,
ADD COLUMN     "lastBootId" BIGINT,
ADD COLUMN     "lastGatewayId" TEXT,
ADD COLUMN     "lastRssi" DOUBLE PRECISION,
ADD COLUMN     "lastSeq" INTEGER,
ADD COLUMN     "lastSnr" DOUBLE PRECISION,
ADD COLUMN     "lastTemperatureC" DOUBLE PRECISION,
ADD COLUMN     "lastTransport" "Transport";

-- AlterTable
ALTER TABLE "geofences" ADD COLUMN     "revision" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "telemetry" ADD COLUMN     "activity" INTEGER,
ADD COLUMN     "ageSec" INTEGER,
ADD COLUMN     "autonomous" BOOLEAN,
ADD COLUMN     "backfill" BOOLEAN,
ADD COLUMN     "batteryMv" INTEGER,
ADD COLUMN     "bootId" BIGINT,
ADD COLUMN     "cfgVersion" BIGINT,
ADD COLUMN     "claimedAt" TIMESTAMP(3),
ADD COLUMN     "events" JSONB,
ADD COLUMN     "gatewayId" TEXT,
ADD COLUMN     "motionState" TEXT,
ADD COLUMN     "processedAt" TIMESTAMP(3),
ADD COLUMN     "rssi" DOUBLE PRECISION,
ADD COLUMN     "seq" INTEGER,
ADD COLUMN     "snr" DOUBLE PRECISION,
ADD COLUMN     "temperatureC" DOUBLE PRECISION,
ADD COLUMN     "transport" "Transport";

-- CreateTable
CREATE TABLE "gateways" (
    "id" TEXT NOT NULL,
    "farmId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "keyPrefix" TEXT NOT NULL,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "minIntervalSec" INTEGER NOT NULL DEFAULT 30,
    "revokedAt" TIMESTAMP(3),
    "keyRotatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "gateways_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "gateways_keyHash_key" ON "gateways"("keyHash");

-- CreateIndex
CREATE INDEX "gateways_farmId_idx" ON "gateways"("farmId");

-- The two indexes on "telemetry" (telemetry_gatewayId_timestamp_idx, telemetry_deviceId_bootId_seq_key) are NOT built here:
-- a plain CREATE INDEX blocks every write to "telemetry" while it runs. They are 0018 and 0019, one statement per file, built
-- with CREATE INDEX CONCURRENTLY (it cannot run inside the transaction block that a multi-statement script gets).

-- AddForeignKey: NOT VALID = no scan of "telemetry" while the lock is held (every existing row has gatewayId NULL anyway);
-- the validation (SHARE UPDATE EXCLUSIVE, writes continue) is 0020.
ALTER TABLE "telemetry" ADD CONSTRAINT "telemetry_gatewayId_fkey" FOREIGN KEY ("gatewayId") REFERENCES "gateways"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;

-- AddForeignKey
ALTER TABLE "gateways" ADD CONSTRAINT "gateways_farmId_fkey" FOREIGN KEY ("farmId") REFERENCES "farms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

