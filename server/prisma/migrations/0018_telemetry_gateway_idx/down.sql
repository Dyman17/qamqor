-- Manual rollback of 0018 (prisma ignores this file). One statement per file again: CONCURRENTLY cannot run in a transaction block.
DROP INDEX CONCURRENTLY IF EXISTS "telemetry_gatewayId_timestamp_idx";
