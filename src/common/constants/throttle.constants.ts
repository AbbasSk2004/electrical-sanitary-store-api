/**
 * Rate limits for the admin write endpoints that are expensive rather than
 * sensitive.
 *
 * Login already has its own, much tighter limit (see `THROTTLE_LOGIN_*`): it is
 * the one route a stranger can reach and the one a password can be guessed
 * against. These limits protect a different thing — a signed-in owner's client
 * looping, or a stuck retry hammering the image host or the database.
 *
 * They are deliberately generous. A human saving settings or uploading photos
 * will never approach them; a runaway `useEffect` will be stopped within a
 * minute. An over-tight limit on the settings screen would be worse than no
 * limit at all, because it would fail legitimate work at the exact moment the
 * owner is trying to fix the shop.
 */
export const ADMIN_SETTINGS_THROTTLE = { ttl: 60_000, limit: 60 } as const;

export const ADMIN_UPLOAD_THROTTLE = { ttl: 60_000, limit: 30 } as const;
