-- Additive: push subscriptions and the outbox of urgent pushes. Two new tables; no existing table or row is touched.
CREATE TABLE "push_installations" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "farmId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "consent" BOOLEAN NOT NULL DEFAULT false,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "registeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "push_installations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "push_outbox" (
    "id" TEXT NOT NULL,
    "alertId" TEXT NOT NULL,
    "installationId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "push_outbox_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "push_installations_token_key" ON "push_installations"("token");
CREATE INDEX "push_installations_farmId_idx" ON "push_installations"("farmId");
CREATE INDEX "push_installations_userId_idx" ON "push_installations"("userId");
CREATE UNIQUE INDEX "push_outbox_alertId_installationId_key" ON "push_outbox"("alertId", "installationId");
CREATE INDEX "push_outbox_status_nextAttemptAt_idx" ON "push_outbox"("status", "nextAttemptAt");
CREATE INDEX "push_outbox_finishedAt_idx" ON "push_outbox"("finishedAt");

ALTER TABLE "push_installations" ADD CONSTRAINT "push_installations_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "push_installations" ADD CONSTRAINT "push_installations_farmId_fkey" FOREIGN KEY ("farmId") REFERENCES "farms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "push_outbox" ADD CONSTRAINT "push_outbox_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "alerts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "push_outbox" ADD CONSTRAINT "push_outbox_installationId_fkey" FOREIGN KEY ("installationId") REFERENCES "push_installations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
