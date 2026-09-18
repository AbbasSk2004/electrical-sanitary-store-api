import { SetMetadata } from '@nestjs/common';

export const SKIP_CSRF_KEY = 'skipCsrf';

/**
 * Opts a route out of the double-submit CSRF token check.
 *
 * The Origin allow-list check still runs — this only waives the token
 * comparison, which is impossible to satisfy on `POST /api/admin/auth/login`
 * because the client has no session (and therefore no token) yet.
 */
export const SkipCsrf = () => SetMetadata(SKIP_CSRF_KEY, true);
