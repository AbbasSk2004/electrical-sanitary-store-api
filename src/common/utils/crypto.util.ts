import { randomBytes, timingSafeEqual } from 'node:crypto';

/** A URL-safe random token — used for the CSRF double-submit value. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/**
 * Constant-time string comparison.
 *
 * Used for the CSRF token check. A plain `===` leaks, through timing, how many
 * leading characters of a guessed token were correct; `timingSafeEqual` does not.
 * Lengths are compared first because `timingSafeEqual` throws on a length
 * mismatch — and length itself is not secret.
 */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufferA = Buffer.from(a);
  const bufferB = Buffer.from(b);

  if (bufferA.length !== bufferB.length) {
    return false;
  }

  return timingSafeEqual(bufferA, bufferB);
}
