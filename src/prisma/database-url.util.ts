/**
 * Connection-pool tuning, expressed as extra parameters on the database URL.
 *
 * ## Why the URL and not a config object
 *
 * The MariaDB driver owns the parsing of `DATABASE_URL`: it knows how to decode
 * a percent-encoded password, an IPv6 host, an embedded database name and the
 * vendor-specific options (`ssl-mode`, …). Re-implementing that parse here to
 * build a configuration object would mean every future URL feature is handled
 * twice — and the second implementation is the one that would be wrong. The
 * driver already accepts pool options as query parameters (`connectionLimit`,
 * `minimumIdle`, `connectTimeout`), so this helper only appends them and lets the
 * driver do the rest.
 *
 * `connectTimeout` is worth stating explicitly: the driver's own default is
 * **1000 ms**, which is comfortable on a loopback database and tight for a
 * managed one in another region. It is raised here to match the pool's
 * acquisition budget, so a cold start has the same allowance as a warm one.
 */

export interface PoolSettings {
  /** Maximum connections this process may hold open. */
  connectionLimit: number;
  /** Connections the pool keeps warm; the rest are reaped after `idleTimeout`. */
  minimumIdle: number;
  /** TCP + TLS + authentication budget for one new connection, in milliseconds. */
  connectTimeoutMs: number;
}

export function withPoolSettings(rawUrl: string, settings: PoolSettings): string {
  let url: URL;

  try {
    url = new URL(rawUrl);
  } catch {
    // Leave an unparseable URL exactly as it was. The driver will either parse a
    // shape this helper did not expect, or fail with its own, more accurate
    // message — neither of which should be replaced by a crash in here.
    return rawUrl;
  }

  url.searchParams.set('connectionLimit', String(settings.connectionLimit));
  url.searchParams.set('minimumIdle', String(settings.minimumIdle));
  url.searchParams.set('connectTimeout', String(settings.connectTimeoutMs));

  return url.toString();
}
