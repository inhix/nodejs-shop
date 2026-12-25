/** Bound into the sealed value, so a secret copied to another user's row does not open there. */
export function secretContext(userId: string): string {
  return `second-factor:${userId}`;
}
