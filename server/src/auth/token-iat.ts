/**
 * `iat` (whole seconds) for a token issued now to a user whose password changed at `passwordChangedAt`.
 * JwtStrategy rejects iat <= floor(passwordChangedAt / 1000), so a token minted in the same second as the change
 * would be dead on arrival: its iat moves just past that second (at most one second ahead; jsonwebtoken does not
 * reject a future iat). Accepted trade-off: a token issued in that same second is valid
 * only from the next second, and a token issued one second later in the same window shares the revocation boundary,
 * so two tokens minted within one second of a password change can both be revoked by the next change (a 1-second
 * double-revocation window; never an authorization gap). Returns undefined when the password never changed (jsonwebtoken then stamps the current time).
 */
export function tokenIat(now: Date, passwordChangedAt?: Date | null): number | undefined {
  if (!passwordChangedAt) return undefined;
  return Math.max(Math.floor(now.getTime() / 1000), Math.floor(passwordChangedAt.getTime() / 1000) + 1);
}
