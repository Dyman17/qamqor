/** A 401 may end the session only if the token that was rejected is still the current one
 *  (a newer token can have been stored while the request was in flight, e.g. after «sign out everywhere»). */
export function shouldClearSession(sent: string | null | undefined, current: string | null | undefined): boolean {
  return Boolean(sent) && sent === current;
}
