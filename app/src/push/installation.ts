// The registration of this phone with a fresh installation id when the server says the id belongs to someone else. Pure: node --test runs it.
// Case: account A's row stayed on the server after a failed unregister at sign-out, the FCM token rotated, then account B signs in on the same phone
// with the same stored id: PUT answers 409 INSTALLATION_ID_TAKEN. A new id is made once and the PUT repeated once; a second failure goes to the caller.

export const isIdTaken = (e: unknown): boolean => {
  const x = e as { status?: unknown; code?: unknown } | null;
  return !!x && x.status === 409 && x.code === 'INSTALLATION_ID_TAKEN';
};

/** `put(id)` registers; `rotate()` stores and returns a new id. At most two calls of `put`, one of `rotate`. Returns the answer and the id that worked. */
export async function putWithFreshId<R>(id: string, put: (id: string) => Promise<R>, rotate: () => Promise<string>): Promise<{ result: R; id: string }> {
  try {
    return { result: await put(id), id };
  } catch (e) {
    if (!isIdTaken(e)) throw e;
    const next = await rotate();
    return { result: await put(next), id: next };
  }
}
