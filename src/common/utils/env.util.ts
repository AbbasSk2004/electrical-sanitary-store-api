/**
 * Typed readers for environment variables.
 *
 * Blank strings (`FOO=`) are treated as *absent*, never as an empty value —
 * that is what makes the strict validation in `config/env.validation.ts`
 * meaningful, and it keeps a half-filled `.env` from silently booting.
 */

export function readEnv(name: string): string | undefined {
  const value = process.env[name];
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

export function readEnvInt(name: string, fallback: number): number {
  const value = readEnv(name);
  if (value === undefined) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

export function readEnvBool(name: string, fallback: boolean): boolean {
  const value = readEnv(name);
  if (value === undefined) {
    return fallback;
  }
  return value.toLowerCase() === 'true';
}

/** Comma-separated list, trimmed, with blank entries removed. */
export function readEnvList(name: string): string[] {
  const value = readEnv(name);
  if (value === undefined) {
    return [];
  }
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}
