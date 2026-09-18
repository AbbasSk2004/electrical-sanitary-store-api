/** Store settings as the storefront consumes them — public fields only. */
export interface PublicStoreSettings {
  storeName: string;
  tagline: string;
  description: string;
  logoUrl: string;
  /** Digits only, including country code (e.g. `96170123456`). Empty when unset. */
  whatsappNumber: string;
  phone: string;
  email: string;
  address: string;
  openingHours: string;
  currencyCode: string;
  currencySymbol: string;
  social: {
    facebook: string;
    instagram: string;
  };
}

/** Everything the owner can see and edit, including internal policy values. */
export interface AdminStoreSettings extends PublicStoreSettings {
  /**
   * Default `minimumStock` pre-filled when creating a product.
   * Internal operational policy — never exposed publicly.
   */
  defaultMinimumStock: number;

  /**
   * Cloudinary `public_id` of the current logo, or `''` when the logo is an
   * external URL. The admin form round-trips this so the API can tell which
   * previous asset (if any) it owns and may delete when the logo is replaced.
   * Never part of the public projection.
   */
  logoPublicId: string;
}
