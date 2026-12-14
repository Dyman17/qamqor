-- Additive: stored answers of fence writes that carried a client operation id (safe repeat after a lost reply). A new table; no existing
-- table or row is touched.
CREATE TABLE "geofence_operations" (
    "id" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "farmId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "geofenceId" TEXT,
    "requestHash" TEXT NOT NULL,
    "response" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "geofence_operations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "geofence_operations_operationId_key" ON "geofence_operations"("operationId");
CREATE INDEX "geofence_operations_createdAt_idx" ON "geofence_operations"("createdAt");
CREATE INDEX "geofence_operations_farmId_idx" ON "geofence_operations"("farmId");

ALTER TABLE "geofence_operations" ADD CONSTRAINT "geofence_operations_farmId_fkey" FOREIGN KEY ("farmId") REFERENCES "farms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
