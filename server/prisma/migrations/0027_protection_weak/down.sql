-- Manual rollback of 0027 (prisma ignores this file). The columns are nullable and unknown to the previous server, which keeps working with them present,
-- so the usual rollback is to deploy the previous server and leave the schema as it is.
-- The enum value 'PROTECTION_WEAK' cannot be dropped in PostgreSQL. A previous server reading an alert row with an enum value its client does not know
-- FAILS the query (alert lists, the dedupe lookup), so delete such alerts BEFORE the old server starts:
--   DELETE FROM "alerts" WHERE "type"::text = 'PROTECTION_WEAK';
-- Optional cleanup of the columns (loses the protection-weak state and the two history flags):
ALTER TABLE "telemetry" DROP COLUMN IF EXISTS "signalled";
ALTER TABLE "telemetry" DROP COLUMN IF EXISTS "protectionWeak";
ALTER TABLE "devices" DROP COLUMN IF EXISTS "protectionStateAt";
ALTER TABLE "devices" DROP COLUMN IF EXISTS "protectionWeakSince";
