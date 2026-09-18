/**
 * Username normalisation.
 *
 * The owner's username is matched **case-insensitively and without surrounding
 * whitespace**, which is what anyone typing a username expects.
 *
 * This is done in application code rather than left to the database for a
 * specific reason: MySQL's default collation happens to be case-insensitive, so
 * `WHERE username = 'OWNER'` would match `owner` today — and would silently stop
 * matching the moment the column collation changed to a binary one, locking the
 * owner out of their own shop. Normalising explicitly makes the behaviour visible
 * in the code and independent of the storage engine.
 *
 * It is applied on **both** sides: to the stored value (the seed script) and to
 * the submitted value (the login DTO). Normalising only one side is the classic
 * way to create an account nobody can log into.
 */
export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase();
}
