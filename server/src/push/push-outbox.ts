/** Relevance window of an urgent push: nothing is sent later than this after the event (project limit, not an SLA). */
export const PUSH_RELEVANCE_MS = 60_000;

/**
 * Writes one outbox row per subscribed installation of the farm, using the CALLER's transaction client: the rows exist if and only if
 * the alert row was committed. Only installations that consented, are not expired and whose user is a member of the farm now.
 * Returns the number of rows (0 = nobody to notify; no wake-up is needed).
 */
export async function enqueueBreachPush(tx: any, alert: { id: string; farmId: string }, eventAt: Date, now: Date = new Date()): Promise<number> {
  const installs: Array<{ id: string; userId: string }> = await tx.pushInstallation.findMany({
    where: { farmId: alert.farmId, consent: true, expiresAt: { gt: now } },
    select: { id: true, userId: true },
  });
  if (installs.length === 0) return 0;
  const members: Array<{ userId: string }> = await tx.farmMember.findMany({
    where: { farmId: alert.farmId, userId: { in: [...new Set(installs.map((i) => i.userId))] } },
    select: { userId: true },
  });
  const ok = new Set(members.map((m) => m.userId));
  const rows = installs.filter((i) => ok.has(i.userId));
  if (rows.length === 0) return 0;
  const expiresAt = new Date(eventAt.getTime() + PUSH_RELEVANCE_MS);
  await tx.pushOutbox.createMany({
    data: rows.map((i) => ({ alertId: alert.id, installationId: i.id, status: 'PENDING', nextAttemptAt: now, expiresAt })),
    skipDuplicates: true,
  });
  return rows.length;
}
