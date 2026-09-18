/**
 * The public cache contract, as the API sees it.
 *
 * ## Why the API owns this now
 *
 * The storefront's cache lives in the Next.js application, but the *decision* to
 * expire it belongs to whoever changed the database — and that is this API. Two
 * reasons the mapping is defined here rather than being driven from the browser:
 *
 *   1. **The browser cannot be trusted with it, and cannot reach it.** The
 *      storefront and the admin API are different origins in production, and the
 *      session cookie is scoped to the API's origin. A browser request to the
 *      storefront's revalidation route therefore carries no credential at all, so
 *      a browser-driven design works in development (two ports, one site) and
 *      silently stops working the moment the two are deployed separately.
 *   2. **It is one place, next to the writes it describes.** A path prefix here
 *      says "a write to this resource makes that tag stale". Nothing in a
 *      controller or a service has to remember it.
 *
 * ## The vocabulary is deliberately tiny
 *
 * Three tags, not one per product. A slug change invalidates `products`, and the
 * cached entry for the *old* URL carries that same tag, so the old URL stops
 * being served stale without a per-slug key to keep in step. Fewer tags, fewer
 * ways to forget one.
 *
 * The storefront defines the same three names in its own
 * `lib/cache/public-cache.ts` — once per side, which is the contract. A tag the
 * storefront does not know is refused there, so this list can never grow into a
 * "purge anything" button.
 */

export const PUBLIC_CACHE_TAGS = {
  /** Store name, tagline, address, phone, WhatsApp number, opening hours. */
  settings: 'settings',
  /** The category list and each category page (both include product counts). */
  categories: 'categories',
  /** Product listings, product pages, availability, and the sitemap's slugs. */
  products: 'products',
} as const;

export type PublicCacheTag = (typeof PUBLIC_CACHE_TAGS)[keyof typeof PUBLIC_CACHE_TAGS];

/**
 * What a successful write to a given admin resource makes stale on the storefront.
 *
 * Keyed by API path prefix, so the rule is decided by *what was written*, not by
 * which screen happened to call it. Resources that never reach a customer are
 * absent on purpose — see the note at the end of the table.
 */
const PUBLIC_DEPENDENCIES: ReadonlyArray<{ prefix: string; tags: readonly PublicCacheTag[] }> = [
  // Name, tagline, address, phone, WhatsApp number, hours: header and footer, everywhere.
  { prefix: '/api/admin/settings', tags: [PUBLIC_CACHE_TAGS.settings] },
  // A product also changes the per-category product counts and the category name shown
  // on a product page, so `categories` is not optional here.
  {
    prefix: '/api/admin/products',
    tags: [PUBLIC_CACHE_TAGS.products, PUBLIC_CACHE_TAGS.categories],
  },
  // ...and a category carries products, so a rename or a deactivation changes what
  // product listings and product pages show.
  {
    prefix: '/api/admin/categories',
    tags: [PUBLIC_CACHE_TAGS.categories, PUBLIC_CACHE_TAGS.products],
  },
  // Availability is customer-visible on product cards and product pages, so anything
  // that moves stock makes the product cache stale. Category counts are computed from
  // `isActive`, not from stock, so they are deliberately not invalidated here.
  { prefix: '/api/admin/inventory', tags: [PUBLIC_CACHE_TAGS.products] },
  { prefix: '/api/admin/sales', tags: [PUBLIC_CACHE_TAGS.products] },
  { prefix: '/api/admin/purchases', tags: [PUBLIC_CACHE_TAGS.products] },
  //
  // Deliberately absent, because nothing about them reaches a customer:
  //   /api/admin/suppliers  — a supplier is a label on a purchase
  //   /api/admin/expenses   — operating costs, never published
  //   /api/admin/auth       — the owner's own credentials
  //   /api/admin/uploads    — a stored file is not attached to a product until the
  //                           image endpoints on /api/admin/products say so
];

/**
 * The public tags a write to this admin path invalidates.
 *
 * Matching is on whole path segments (`/api/admin/sales` matches
 * `/api/admin/sales/42/return` but not a hypothetical `/api/admin/sales-returns`),
 * so a future sibling resource cannot be swept in by a prefix coincidence.
 */
export function publicDependenciesForAdminPath(adminPath: string): PublicCacheTag[] {
  const path = adminPath.replace(/\/+$/, '');

  const tags = PUBLIC_DEPENDENCIES.filter(
    (entry) => path === entry.prefix || path.startsWith(`${entry.prefix}/`),
  ).flatMap((entry) => [...entry.tags]);

  return [...new Set(tags)];
}
