-- Manual rollback of 0019 (prisma ignores this file).
DROP INDEX CONCURRENTLY IF EXISTS "telemetry_deviceId_bootId_seq_key";
