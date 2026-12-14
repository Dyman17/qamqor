-- Validates the NOT VALID foreign key of 0016. Takes only SHARE UPDATE EXCLUSIVE: reads and writes continue while it scans.
ALTER TABLE "telemetry" VALIDATE CONSTRAINT "telemetry_gatewayId_fkey";
