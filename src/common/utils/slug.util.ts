/**
 * URL slug helpers.
 *
 * Slugs are the public identity of a product or category: `/products/schneider-16a-breaker`
 * rather than a UUID.  They must be unique, stable and human-readable, including
 * for the Arabic product names this shop will inevitably enter.
 */

const MAX_SLUG_LENGTH = 180;
const MAX_UNIQUENESS_ATTEMPTS = 50;

/**
 * Convert arbitrary text into a URL-safe slug.
 *
 * Unicode letters and digits are preserved (so `مفتاح 16 أمبير` survives instead
 * of collapsing to an empty string), Latin diacritics are folded, everything
 * else becomes a single hyphen.
 */
export function slugify(input: string): string {
  const slug = input
    .normalize('NFKD')
    // Fold Latin diacritics (é → e) but keep non-Latin scripts intact.
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, '');

  return slug;
}

/**
 * Produce a slug that is not taken yet.
 *
 * `isTaken` is supplied by the caller (a Prisma existence check) so this stays
 * free of database concerns.  Collisions get a numeric suffix: `cable-2`, `cable-3`.
 * The database still enforces uniqueness — this just avoids failing a save the
 * user clearly intended to make.
 */
export async function generateUniqueSlug(
  source: string,
  isTaken: (slug: string) => Promise<boolean>,
  fallback = 'item',
): Promise<string> {
  const base = slugify(source) || fallback;

  if (!(await isTaken(base))) {
    return base;
  }

  for (let suffix = 2; suffix <= MAX_UNIQUENESS_ATTEMPTS; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!(await isTaken(candidate))) {
      return candidate;
    }
  }

  // Pathological case: fall back to a time-derived suffix rather than throwing.
  return `${base}-${Date.now().toString(36)}`;
}
