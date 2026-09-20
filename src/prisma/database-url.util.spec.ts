import { withPoolSettings } from './database-url.util';

/**
 * The pool settings travel as URL parameters so the driver keeps ownership of
 * parsing the URL. These tests pin the two properties that matter: the tuning is
 * added, and nothing the driver needs is lost or mangled on the way.
 */
describe('withPoolSettings', () => {
  const SETTINGS = { connectionLimit: 5, minimumIdle: 1, connectTimeoutMs: 10_000 };

  it('adds the pool parameters', () => {
    const url = new URL(withPoolSettings('mysql://user:pw@host:3306/store_db', SETTINGS));

    expect(url.searchParams.get('connectionLimit')).toBe('5');
    expect(url.searchParams.get('minimumIdle')).toBe('1');
    expect(url.searchParams.get('connectTimeout')).toBe('10000');
  });

  it('overrides values already present in the URL', () => {
    const url = new URL(
      withPoolSettings('mysql://u@h/db?connectionLimit=50&minimumIdle=50', SETTINGS),
    );

    expect(url.searchParams.get('connectionLimit')).toBe('5');
    expect(url.searchParams.get('minimumIdle')).toBe('1');
  });

  it('preserves a percent-encoded password and every unrelated parameter', () => {
    const raw = 'mysql://user:p%40ss%3Aword@host:23503/store_db?ssl-mode=REQUIRED';
    const url = new URL(withPoolSettings(raw, SETTINGS));

    expect(url.username).toBe('user');
    // `new URL` keeps credentials percent-encoded; the driver decodes them.
    expect(decodeURIComponent(url.password)).toBe('p@ss:word');
    expect(url.hostname).toBe('host');
    expect(url.port).toBe('23503');
    expect(url.pathname).toBe('/store_db');
    expect(url.searchParams.get('ssl-mode')).toBe('REQUIRED');
  });

  it('returns an unparseable value untouched so the driver can report it', () => {
    const raw = 'not a connection string';

    expect(withPoolSettings(raw, SETTINGS)).toBe(raw);
  });
});
