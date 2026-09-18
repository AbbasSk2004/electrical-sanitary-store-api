import { Injectable } from '@nestjs/common';

import { DEFAULT_SETTINGS, SETTING_KEYS, SettingKey } from '../common/constants/settings.constants';
import { PrismaService } from '../prisma/prisma.service';
import { ImageStorageService } from '../uploads/image-storage.service';
import { AdminStoreSettings, PublicStoreSettings } from './dto/store-settings.dto';
import { UpdateSettingsDto } from './dto/update-settings.dto';

/**
 * Maps the DTO's camelCase fields onto their stored setting keys.
 *
 * `logoPublicId` is deliberately absent: it is never written verbatim. The logo
 * URL and its asset id are one pair, and which id to store depends on whether the
 * URL was replaced by hand — so that pair is written in `update()` instead of
 * through this generic list.
 */
const WRITABLE_FIELDS: Array<{ field: keyof UpdateSettingsDto; key: SettingKey }> = [
  { field: 'storeName', key: SETTING_KEYS.storeName },
  { field: 'tagline', key: SETTING_KEYS.storeTagline },
  { field: 'description', key: SETTING_KEYS.storeDescription },
  { field: 'logoUrl', key: SETTING_KEYS.storeLogoUrl },
  { field: 'whatsappNumber', key: SETTING_KEYS.storeWhatsappNumber },
  { field: 'phone', key: SETTING_KEYS.storePhone },
  { field: 'email', key: SETTING_KEYS.storeEmail },
  { field: 'address', key: SETTING_KEYS.storeAddress },
  { field: 'openingHours', key: SETTING_KEYS.storeOpeningHours },
  { field: 'currencyCode', key: SETTING_KEYS.currencyCode },
  { field: 'currencySymbol', key: SETTING_KEYS.currencySymbol },
  { field: 'socialFacebook', key: SETTING_KEYS.socialFacebook },
  { field: 'socialInstagram', key: SETTING_KEYS.socialInstagram },
  { field: 'defaultMinimumStock', key: SETTING_KEYS.defaultMinimumStock },
];

/**
 * Store settings: a key/value table plus an explicit mapper.
 *
 * A key/value table means adding a setting later needs no migration. The trade
 * off is that reads are untyped — which is why the mapping back to a typed object
 * happens here, in one place, and why the *public* projection is derived from an
 * allow-list rather than from a filtered full object.
 *
 * That last point is the security-relevant one: `getPublicSettings()` never
 * reads a private key in the first place, so a future private setting cannot leak
 * by someone forgetting to add it to a deny-list.
 */
@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly imageStorage: ImageStorageService,
  ) {}

  /** All settings, with seeded defaults filling any key that was never written. */
  async getAdminSettings(): Promise<AdminStoreSettings> {
    const values = await this.readValues();

    return {
      storeName: values[SETTING_KEYS.storeName],
      tagline: values[SETTING_KEYS.storeTagline],
      description: values[SETTING_KEYS.storeDescription],
      logoUrl: values[SETTING_KEYS.storeLogoUrl],
      whatsappNumber: values[SETTING_KEYS.storeWhatsappNumber],
      phone: values[SETTING_KEYS.storePhone],
      email: values[SETTING_KEYS.storeEmail],
      address: values[SETTING_KEYS.storeAddress],
      openingHours: values[SETTING_KEYS.storeOpeningHours],
      currencyCode: values[SETTING_KEYS.currencyCode],
      currencySymbol: values[SETTING_KEYS.currencySymbol],
      social: {
        facebook: values[SETTING_KEYS.socialFacebook],
        instagram: values[SETTING_KEYS.socialInstagram],
      },
      defaultMinimumStock: Number.parseInt(values[SETTING_KEYS.defaultMinimumStock], 10) || 0,
      logoPublicId: values[SETTING_KEYS.storeLogoPublicId],
    };
  }

  /**
   * Public-safe settings for the storefront.
   *
   * Built by reading only `PUBLIC_SETTING_KEYS`. No cost, margin, stock policy or
   * credential value is ever loaded into memory on this path.
   */
  async getPublicSettings(): Promise<PublicStoreSettings> {
    const values = await this.readValues();

    return {
      storeName: values[SETTING_KEYS.storeName],
      tagline: values[SETTING_KEYS.storeTagline],
      description: values[SETTING_KEYS.storeDescription],
      logoUrl: values[SETTING_KEYS.storeLogoUrl],
      whatsappNumber: values[SETTING_KEYS.storeWhatsappNumber],
      phone: values[SETTING_KEYS.storePhone],
      email: values[SETTING_KEYS.storeEmail],
      address: values[SETTING_KEYS.storeAddress],
      openingHours: values[SETTING_KEYS.storeOpeningHours],
      currencyCode: values[SETTING_KEYS.currencyCode],
      currencySymbol: values[SETTING_KEYS.currencySymbol],
      social: {
        facebook: values[SETTING_KEYS.socialFacebook],
        instagram: values[SETTING_KEYS.socialInstagram],
      },
    };
  }

  /**
   * Apply a partial update. Only provided fields are touched.
   *
   * ## The logo is a pair, not a URL
   *
   * A logo can be a Cloudinary asset this server owns or an external URL it merely
   * displays. The two cases are told apart by the stored `public_id`, which is why
   * the URL and its id are written together here:
   *
   *   • A new `logoPublicId` (from an upload) replaces the stored one.
   *   • A hand-edited `logoUrl` with no id means an external image, so the stored
   *     id is cleared — a later replacement must not try to delete an asset that is
   *     no longer the logo.
   *
   * Deleting the superseded asset happens **after** the write commits, so a failed
   * delete can only leave one orphan in the provider, never a logo URL pointing at
   * something already deleted.
   */
  async update(dto: UpdateSettingsDto): Promise<AdminStoreSettings> {
    const current = await this.readValues();

    const writes = WRITABLE_FIELDS.filter(({ field }) => dto[field] !== undefined).map(
      ({ field, key }) => ({
        key,
        value: String(dto[field]),
      }),
    );

    const previousPublicId = current[SETTING_KEYS.storeLogoPublicId].trim() || null;
    const logoUrlChanged =
      dto.logoUrl !== undefined && dto.logoUrl !== current[SETTING_KEYS.storeLogoUrl];

    const nextPublicId =
      dto.logoPublicId !== undefined
        ? dto.logoPublicId.trim() || null
        : logoUrlChanged
          ? null
          : previousPublicId;

    if (dto.logoUrl !== undefined || dto.logoPublicId !== undefined) {
      writes.push({ key: SETTING_KEYS.storeLogoPublicId, value: nextPublicId ?? '' });
    }

    if (writes.length > 0) {
      await this.prisma.$transaction(
        writes.map((write) =>
          this.prisma.setting.upsert({
            where: { key: write.key },
            create: { key: write.key, value: write.value },
            update: { value: write.value },
          }),
        ),
      );
    }

    if (previousPublicId && previousPublicId !== nextPublicId) {
      await this.imageStorage.delete(previousPublicId);
    }

    return this.getAdminSettings();
  }

  /**
   * Read every setting, falling back to seeded defaults.
   * One query, then a pure merge — no per-key round trips.
   */
  private async readValues(): Promise<Record<SettingKey, string>> {
    const rows = await this.prisma.setting.findMany({ select: { key: true, value: true } });

    const values = { ...DEFAULT_SETTINGS };
    for (const row of rows) {
      if (row.key in values) {
        values[row.key as SettingKey] = row.value;
      }
    }

    return values;
  }
}
