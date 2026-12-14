-- Additive: time and link of the cell-voltage sample that "lastBatteryMv" holds. Nullable, no default: an existing voltage keeps no time
-- (unknown, never guessed) and is replaced by the first measurement that arrives with one.
ALTER TABLE "devices" ADD COLUMN "batteryMeasuredAt" TIMESTAMP(3);
ALTER TABLE "devices" ADD COLUMN "batterySource" TEXT;
