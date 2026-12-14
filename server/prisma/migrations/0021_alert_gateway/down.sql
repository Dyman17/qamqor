-- Manual rollback of 0021 (prisma ignores this file).
ALTER TABLE "alerts" DROP CONSTRAINT IF EXISTS "alerts_gatewayId_fkey";
DROP INDEX IF EXISTS "alerts_gatewayId_idx";
ALTER TABLE "alerts" DROP COLUMN IF EXISTS "gatewayId";
