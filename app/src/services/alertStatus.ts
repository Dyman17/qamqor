// Pure helpers for a failed alert status change (no RN imports, so node --test can run them).

const statusOf = (e: unknown): number | undefined =>
  typeof e === 'object' && e !== null && typeof (e as { status?: unknown }).status === 'number' ? (e as { status: number }).status : undefined;

/** 409 on PATCH /alerts/:id/status means the alert was closed meanwhile; other statuses keep the caller's generic text. */
export function alertPatchErrorText(e: unknown, generic: string): string {
  return statusOf(e) === 409 ? 'Оповещение уже закрыто' : generic;
}

/** 404 (gone) and 409 (closed elsewhere) mean the list is stale. */
export function alertPatchNeedsRefresh(e: unknown): boolean {
  const s = statusOf(e);
  return s === 404 || s === 409;
}

export interface CardError {
  key: string;
  id: string;
  text: string;
  /** the row status when the failure happened */
  status: string;
}

/** The error text for a card, or null: another farm, another alert, or the row has changed since the failure. */
export function cardErrorVisible(err: CardError | null, key: string, item: { id: string; status: string }): string | null {
  return err && err.key === key && err.id === item.id && err.status === item.status ? err.text : null;
}
