/**
 * Authentication constants.
 *
 * `BCRYPT_ROUNDS` is the cost factor. 12 is a deliberate choice: roughly a
 * quarter of a second per verification on a normal CPU, which is unnoticeable on
 * a login screen but multiplies an offline attacker's cost enormously.  Raising
 * it further would start to matter on cheap hosting.
 */
export const BCRYPT_ROUNDS = 12;

/**
 * A real bcrypt hash of a value nobody knows, used when the submitted username
 * does not exist.
 *
 * Without it, a missing username returns in microseconds while an existing one
 * takes ~250 ms — a timing oracle that tells an attacker which usernames are
 * real. Comparing against this dummy hash keeps the work (and therefore the
 * response time) identical in both cases. The cost factor must stay in step with
 * `BCRYPT_ROUNDS` for the timings to match.
 */
export const DUMMY_PASSWORD_HASH = '$2b$12$ECfqeQwrHXb5UJDb2UrdXuXgLJz3XqvSywcHz9AuJG3m1fn0z8rnW';

/** Request header carrying the CSRF token echoed from the `admin_csrf` cookie. */
export const CSRF_HEADER_NAME = 'x-csrf-token';

/** The admin session is issued to exactly one account. */
export const JWT_STRATEGY_NAME = 'admin-jwt';

/** Sent for every failed credential check — never reveals whether the user exists. */
export const GENERIC_LOGIN_FAILURE_MESSAGE = 'اسم المستخدم أو كلمة المرور غير صحيحة';
