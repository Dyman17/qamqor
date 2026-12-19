-- Manual rollback of 0026 (prisma ignores this file).
DROP INDEX CONCURRENTLY IF EXISTS "telemetry_timestamp_idx";
