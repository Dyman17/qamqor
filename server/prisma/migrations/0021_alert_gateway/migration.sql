-- Additive: which base a base alert is about (the app names the base and shows when it was last heard).
-- A nullable column and an index on a small table; no existing row is rewritten except the backfill below.
ALTER TABLE "alerts" ADD COLUMN "gatewayId" TEXT;

-- Open and resolved GATEWAY_OFFLINE alerts carry "GATEWAY_OFFLINE:<gatewayId>" in dedupeKey; link them when that base still exists
-- and belongs to the alert's own farm. GATEWAY_RESTORED notes of the past stay unlinked (only their text names the base).
UPDATE "alerts" a
SET "gatewayId" = g."id"
FROM "gateways" g
WHERE a."type" = 'GATEWAY_OFFLINE'
  AND a."dedupeKey" = 'GATEWAY_OFFLINE:' || g."id"
  AND g."farmId" = a."farmId";

CREATE INDEX "alerts_gatewayId_idx" ON "alerts"("gatewayId");

ALTER TABLE "alerts" ADD CONSTRAINT "alerts_gatewayId_fkey" FOREIGN KEY ("gatewayId") REFERENCES "gateways"("id") ON DELETE SET NULL ON UPDATE CASCADE;
