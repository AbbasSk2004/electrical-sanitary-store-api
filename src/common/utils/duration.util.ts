/**
 * Parse a `ms`-style duration (`30m`, `12h`, `7d`) into milliseconds.
 *
 * Kept dependency-free on purpose: session lifetime and cookie lifetime must
 * always agree, and this is the single place that decides what a duration means.
 */
export function parseDurationToMs(value: string): number {
  const match = /^(\d+)\s*(ms|s|m|h|d)?$/.exec(value.trim());
  if (!match) {
    throw new Error(
      `Invalid duration "${value}". Use a value such as 30m, 12h or 7d (a bare number is seconds).`,
    );
  }

  const amount = Number.parseInt(match[1], 10);
  const unit = match[2] ?? 's';
  const multipliers: Record<string, number> = {
    ms: 1,
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };

  return amount * multipliers[unit];
}
