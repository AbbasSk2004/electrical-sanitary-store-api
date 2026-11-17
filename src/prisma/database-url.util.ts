import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { PoolConfig } from 'pg';

export interface PoolSettings {
  connectionLimit: number;
  minimumIdle: number;
  connectTimeoutMs: number;
}

/** Shared transport policy for runtime pools and file-based Prisma CLI URLs. */
function parseDatabaseUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('DATABASE_URL must use postgresql:// or postgres://.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  for (const key of ['sslmode', 'sslrootcert']) {
    if (url.searchParams.getAll(key).length > 1) {
      throw new Error('DATABASE_URL must not contain repeated TLS parameters.');
    }
  }
  const mode = url.searchParams.get('sslmode');
  if (!local && mode !== 'verify-full') {
    throw new Error(
      'Remote DATABASE_URL requires sslmode=verify-full and an Aiven CA certificate.',
    );
  }
  if (mode && mode !== 'verify-full' && mode !== 'disable') {
    throw new Error('Use sslmode=verify-full, or sslmode=disable for a loopback database.');
  }
  return url;
}

/** Prisma CLI commands keep a CA file path; inline PEM never enters the URL. */
export function verifiedDatabaseUrl(rawUrl: string, caFile?: string): string {
  const url = parseDatabaseUrl(rawUrl);
  const mode = url.searchParams.get('sslmode');
  if (mode === 'verify-full') {
    const certificate = caFile || url.searchParams.get('sslrootcert');
    if (!certificate) {
      throw new Error('Set DATABASE_SSL_CA_FILE or sslrootcert for verified PostgreSQL TLS.');
    }
    url.searchParams.set('sslrootcert', certificate);
  }
  return url.toString();
}

export function postgresPoolConfig(
  rawUrl: string,
  settings: PoolSettings,
  caFile?: string,
  caPem?: string,
): PoolConfig {
  const url = parseDatabaseUrl(rawUrl);
  const certificate = caFile || url.searchParams.get('sslrootcert');
  const inlineCertificate = caPem?.trim() ? caPem : undefined;
  const tls = url.searchParams.get('sslmode') === 'verify-full';
  let ca: string | undefined;
  if (tls) {
    if (inlineCertificate && certificate) {
      throw new Error('Set only one PostgreSQL CA source: DATABASE_SSL_CA_PEM or a CA file.');
    }
    if (!inlineCertificate && !certificate) {
      throw new Error(
        'Verified PostgreSQL TLS requires DATABASE_SSL_CA_PEM, DATABASE_SSL_CA_FILE or sslrootcert.',
      );
    }
    try {
      ca = inlineCertificate ?? readFileSync(certificate!, 'utf8');
      new X509Certificate(ca);
    } catch {
      throw new Error('The PostgreSQL CA certificate must be readable and contain valid PEM.');
    }
  }
  for (const key of ['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'ssl', 'uselibpqcompat']) {
    url.searchParams.delete(key);
  }
  url.searchParams.delete('options');
  return {
    connectionString: url.toString(),
    // pg/Node keep their default hostname verification; URL TLS parameters were
    // removed above so they cannot replace this explicit certificate policy.
    ssl: tls ? { ca, rejectUnauthorized: true } : false,
    max: settings.connectionLimit,
    min: settings.minimumIdle,
    connectionTimeoutMillis: settings.connectTimeoutMs,
    idleTimeoutMillis: 30_000,
    options: '-c timezone=UTC',
  };
}
