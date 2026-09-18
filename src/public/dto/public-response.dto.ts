/**
 * Public (storefront) wire shapes.
 *
 * ## The contract of this file
 *
 * Everything here is visible to anyone on the internet, without authentication.
 * That makes these interfaces a security boundary, not a convenience: a field that
 * appears here is a field the whole world can read.
 *
 * What is deliberately **absent**, and why:
 *
 *   • `costPrice`           — the shop's buy price. Publishing it would expose the
 *                            margin on every item to any competitor.
 *   • `stockQuantity`       — exact stock levels. Customers get a coarse
 *                            `availability` label instead, which is what a
 *                            storefront actually needs to show.
 *   • `minimumStock`        — internal reorder policy.
 *   • supplier, purchase or movement data — internal operations.
 *   • any profit or total figure — financial data.
 *
 * Note also what is *not* used on this path: the admin product mappers. Public
 * reads use their own `select`, so a field added to an admin response cannot
 * silently start appearing here.
 */

/** Coarse availability. Never the number of units. */
export type PublicAvailability = 'available' | 'out_of_stock';

export interface PublicProductImage {
  imageUrl: string;
  isPrimary: boolean;
}

export interface PublicProductListItem {
  id: string;
  name: string;
  slug: string;
  /** Short reference printed in the WhatsApp enquiry. */
  sku: string | null;
  brand: string | null;
  unit: string;
  /** Retail price only — decimal string, formatted by the client for display. */
  sellingPrice: string;
  availability: PublicAvailability;
  category: { id: string; name: string; slug: string } | null;
  primaryImageUrl: string | null;
}

export interface PublicProductDetail extends PublicProductListItem {
  description: string | null;
  images: PublicProductImage[];
}

export interface PublicCategorySummary {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  imageUrl: string | null;
  /** How many active products the category currently holds. */
  productCount: number;
}

/**
 * A category detail is currently identical to the summary — the storefront's
 * category page shows the same fields. Kept as an alias rather than an empty
 * `interface extends` so the intent ("same shape for now") is explicit and adding
 * a field later is a one-line change.
 */
export type PublicCategoryDetail = PublicCategorySummary;

/** Minimal payload for `sitemap.xml` generation — slugs and last-modified dates. */
export interface PublicProductSitemapEntry {
  slug: string;
  updatedAt: Date;
}
