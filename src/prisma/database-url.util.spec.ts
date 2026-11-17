import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rootCertificates } from 'node:tls';

import { postgresPoolConfig, verifiedDatabaseUrl } from './database-url.util';

const SETTINGS = { connectionLimit: 5, minimumIdle: 0, connectTimeoutMs: 10_000 };
const LOCAL_URL = 'postgresql://postgres:postgres@127.0.0.1:5432/store_test';

describe('PostgreSQL connection configuration', () => {
  let certificateDirectory: string;
  let caFile: string;

  beforeAll(() => {
    certificateDirectory = mkdtempSync(join(tmpdir(), 'store-database-url-'));
    caFile = join(certificateDirectory, 'ca.pem');
    writeFileSync(caFile, rootCertificates[0]);
  });

  afterAll(() => {
    unlinkSync(caFile);
    rmdirSync(certificateDirectory);
  });

  it('rejects invalid URLs and MySQL connections without echoing credentials', () => {
    for (const value of ['not a URL', 'mysql://user:private-fixture-value@host/db']) {
      expect(() => verifiedDatabaseUrl(value)).toThrow(/DATABASE_URL/);
      try {
        verifiedDatabaseUrl(value);
      } catch (error) {
        expect((error as Error).message).not.toContain('private-fixture-value');
      }
    }
  });

  it('rejects repeated TLS parameters instead of allowing parser ambiguity', () => {
    expect(() =>
      verifiedDatabaseUrl(`${LOCAL_URL}?sslmode=disable&sslmode=verify-full`, caFile),
    ).toThrow(/repeated TLS/);
  });

  it('requires verify-full and a CA file for remote databases', () => {
    for (const suffix of ['', '?sslmode=disable', '?sslmode=require', '?sslmode=verify-ca']) {
      expect(() =>
        verifiedDatabaseUrl(`postgresql://user@aiven.example/db${suffix}`, caFile),
      ).toThrow(/sslmode=verify-full/);
    }
    expect(() =>
      verifiedDatabaseUrl('postgresql://user@aiven.example/db?sslmode=verify-full'),
    ).toThrow(/CA_FILE or sslrootcert/);
  });

  it('preserves encoded credentials, database identity and unrelated URL parameters', () => {
    const url = new URL(
      verifiedDatabaseUrl(
        'postgresql://user:p%40ss%3Aword@aiven.example:23503/store_db?sslmode=verify-full&application_name=store',
        caFile,
      ),
    );
    expect(url.username).toBe('user');
    expect(decodeURIComponent(url.password)).toBe('p@ss:word');
    expect(url.hostname).toBe('aiven.example');
    expect(url.port).toBe('23503');
    expect(url.pathname).toBe('/store_db');
    expect(url.searchParams.get('application_name')).toBe('store');
    expect(url.searchParams.get('sslrootcert')).toBe(caFile);
  });

  it('allows local connections without TLS and requires explicit verified TLS otherwise', () => {
    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      expect(() => verifiedDatabaseUrl(`postgres://user@${host}/store_test`)).not.toThrow();
      expect(() =>
        verifiedDatabaseUrl(`postgres://user@${host}/store_test?sslmode=disable`),
      ).not.toThrow();
      expect(() =>
        verifiedDatabaseUrl(`postgres://user@${host}/store_test?sslmode=require`),
      ).toThrow();
    }
  });

  it('configures a small local pool and explicit UTC sessions', () => {
    expect(postgresPoolConfig(LOCAL_URL, SETTINGS)).toMatchObject({
      connectionString: LOCAL_URL,
      ssl: false,
      max: 5,
      min: 0,
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 30_000,
      options: '-c timezone=UTC',
    });
  });

  it('prevents URL parameters from replacing certificate validation or UTC sessions', () => {
    const raw = new URL('postgresql://user@aiven.example/db?sslmode=verify-full');
    raw.searchParams.set('sslrootcert', caFile);
    raw.searchParams.set('ssl', 'false');
    raw.searchParams.set('sslcert', 'unused-certificate');
    raw.searchParams.set('sslkey', 'unused-key');
    raw.searchParams.set('uselibpqcompat', 'true');
    raw.searchParams.set('options', '-c timezone=Pacific/Honolulu');
    const config = postgresPoolConfig(raw.toString(), SETTINGS);
    expect(config.ssl).toEqual({ ca: rootCertificates[0], rejectUnauthorized: true });
    expect(config.options).toBe('-c timezone=UTC');
    const sanitized = new URL(config.connectionString!);
    for (const key of [
      'sslmode',
      'sslrootcert',
      'sslcert',
      'sslkey',
      'ssl',
      'uselibpqcompat',
      'options',
    ]) {
      expect(sanitized.searchParams.has(key)).toBe(false);
    }
  });

  it('refuses an unreadable CA file instead of silently connecting without verification', () => {
    expect(() =>
      postgresPoolConfig(
        'postgresql://user@aiven.example/db?sslmode=verify-full',
        SETTINGS,
        join(certificateDirectory, 'missing.pem'),
      ),
    ).toThrow();
  });

  it('uses an inline multiline CA without a file and preserves hostname verification', () => {
    const config = postgresPoolConfig(
      'postgresql://user:p%40ss@aiven.example:23503/db?sslmode=verify-full&ssl=false',
      SETTINGS,
      undefined,
      rootCertificates[0],
    );
    expect(config.ssl).toEqual({ ca: rootCertificates[0], rejectUnauthorized: true });
    const url = new URL(config.connectionString!);
    expect(url.hostname).toBe('aiven.example');
    expect(url.port).toBe('23503');
    expect(decodeURIComponent(url.password)).toBe('p@ss');
    expect(url.searchParams.has('ssl')).toBe(false);
    expect(url.searchParams.has('sslmode')).toBe(false);
    expect(config.ssl).not.toHaveProperty('checkServerIdentity');
  });

  it('rejects invalid inline PEM and literal escaped newline content', () => {
    for (const pem of ['invalid certificate', rootCertificates[0].replace(/\n/g, '\\n')]) {
      expect(() =>
        postgresPoolConfig(
          'postgresql://user@aiven.example/db?sslmode=verify-full',
          SETTINGS,
          undefined,
          pem,
        ),
      ).toThrow(/CA certificate/);
    }
  });

  it('rejects ambiguous inline PEM combined with an environment or URL CA file', () => {
    expect(() =>
      postgresPoolConfig(
        'postgresql://user@aiven.example/db?sslmode=verify-full',
        SETTINGS,
        caFile,
        rootCertificates[0],
      ),
    ).toThrow(/only one PostgreSQL CA source/);
    const url = new URL('postgresql://user@aiven.example/db?sslmode=verify-full');
    url.searchParams.set('sslrootcert', caFile);
    expect(() =>
      postgresPoolConfig(url.toString(), SETTINGS, undefined, rootCertificates[0]),
    ).toThrow(/only one PostgreSQL CA source/);
  });

  it('does not let inline PEM bypass verify-full on a remote connection', () => {
    for (const suffix of ['', '?sslmode=disable', '?sslmode=require']) {
      expect(() =>
        postgresPoolConfig(
          `postgresql://user@aiven.example/db${suffix}`,
          SETTINGS,
          undefined,
          rootCertificates[0],
        ),
      ).toThrow(/sslmode=verify-full/);
    }
  });
});
