-- Manual rollback of 0024 (prisma ignores this file). Only the sample time and link are lost; lastBatteryMv stays.
ALTER TABLE "devices" DROP COLUMN IF EXISTS "batterySource";
ALTER TABLE "devices" DROP COLUMN IF EXISTS "batteryMeasuredAt";
