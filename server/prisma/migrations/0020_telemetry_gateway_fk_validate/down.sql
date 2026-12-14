-- Manual rollback of 0020 (prisma ignores this file). A validated constraint cannot be "un-validated";
-- dropping the constraint is done by the down.sql of 0016, which runs after this one.
SELECT 1;
