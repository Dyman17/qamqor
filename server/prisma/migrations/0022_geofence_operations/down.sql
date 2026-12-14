-- Manual rollback of 0022 (prisma ignores this file). Only the stored answers are lost; no fence is touched.
DROP TABLE IF EXISTS "geofence_operations";
