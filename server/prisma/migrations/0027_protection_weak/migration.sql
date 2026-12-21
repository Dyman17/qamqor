-- Additive: protection-weak state of a collar (device) and the two LoRa flags kept in telemetry history.
-- Every column is nullable without a default: PostgreSQL adds it as a catalog-only change (no table rewrite), the lock is brief.
-- The enum value is added here and NOT used in this migration (no default, index or UPDATE refers to it), which is what PostgreSQL requires
-- when ADD VALUE runs inside a transaction block (PostgreSQL 12+; the same pattern as 0017).
-- No `SET lock_timeout` on purpose: if it fired, `prisma migrate deploy` would record 0027 as FAILED and every later deploy would stop with
-- P3009 until someone runs `prisma migrate resolve --rolled-back`. These ALTERs only wait for a lock behind a long-running transaction.
ALTER TYPE "AlertType" ADD VALUE 'PROTECTION_WEAK';

ALTER TABLE "devices" ADD COLUMN "protectionWeakSince" TIMESTAMP(3);
ALTER TABLE "devices" ADD COLUMN "protectionStateAt" TIMESTAMP(3);

ALTER TABLE "telemetry" ADD COLUMN "protectionWeak" BOOLEAN;
ALTER TABLE "telemetry" ADD COLUMN "signalled" BOOLEAN;
