/**
 * `iat` (whole seconds) for a token issued now to a user whose password changed at `passwordChangedAt`.
 * JwtStrategy rejects iat <= floor(passwordChangedAt / 1000), so a token minted in the same second as the change
 * would be dead on arrival: its iat moves just past that second (at most one second ahead; jsonwebtoken does not
 * reject a future iat). Returns undefined when the password never changed (jsonwebtoken then stamps the current time).
 */
export function tokenIat(now: Date, passwordChangedAt?: Date | null): number | undefined {
  if (!passwordChangedAt) return undefined;
  return Math.max(Math.floor(now.getTime() / 1000), Math.floor(passwordChangedAt.getTime() / 1000) + 1);
}
