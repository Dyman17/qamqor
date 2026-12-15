-- Manual rollback of 0025 (prisma ignores this file). Only subscriptions and queued pushes are lost.
DROP TABLE IF EXISTS "push_outbox";
DROP TABLE IF EXISTS "push_installations";
