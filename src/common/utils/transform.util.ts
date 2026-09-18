/**
 * Shared `class-transformer` transforms.
 *
 * ## Why these exist
 *
 * `@IsOptional()` in class-validator skips validation when a value is `null` or
 * `undefined` — **not** when it is an empty string. So an optional text field sent as
 * `""` from a form passes validation and reaches the service as an empty string. That
 * is almost never what was meant, and in one case it was an actual bug: two products
 * saved with an empty SKU would both store `""`, and the second would be rejected by
 * the unique index that exists to prevent duplicate codes.
 *
 * The rule adopted here is explicit: for an optional field, blank input means "no
 * value", and "no value" is `undefined` at the DTO boundary and `NULL` in the
 * database. Nothing in between.
 *
 * Fields that legitimately need to distinguish "clear this" from "do not change it" —
 * the store settings — deliberately do **not** use these transforms and handle the
 * empty string themselves.
 */

/** Trim a string. Non-strings pass through untouched so validators can reject them. */
export function trimString({ value }: { value: unknown }): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

/**
 * Trim, and treat a blank result as absent.
 *
 * Use on every optional text field.
 */
export function trimOrUndefined({ value }: { value: unknown }): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** Trim, and coerce a blank result to `null` — for a service that wants an explicit null. */
export function trimOrNull({ value }: { value: unknown }): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * Parse a numeric field coming from an HTML input (always a string) into a number.
 *
 * A blank string is treated as `undefined` rather than `0`: a cleared number input
 * means "not provided", and silently turning it into a zero would let a blank field
 * set a price or a stock level to zero.
 */
export function toNumberOrUndefined({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Number(value.trim());
    return Number.isNaN(parsed) ? value : parsed;
  }
  return value;
}

/** Parse a boolean that may arrive as `"true"` / `"false"` from a query string. */
export function toBooleanOrUndefined({ value }: { value: unknown }): unknown {
  if (value === 'true' || value === true) return true;
  if (value === 'false' || value === false) return false;
  if (value === undefined || value === null || value === '') return undefined;
  return value;
}
