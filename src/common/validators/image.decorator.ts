import { applyDecorators } from '@nestjs/common';
import { IsString, IsUrl, Matches, MaxLength } from 'class-validator';

/**
 * Cloudinary `public_id` shape.
 *
 * A public id is a path-like key inside one cloud account: alphanumerics,
 * `_`, `-`, `.`, and `/` separating folders. It is *not* a URL and must not be
 * able to walk upward — `delete` hands this value to the provider, and `..`
 * would turn "delete the asset this row points at" into "delete something else
 * in the account". The nested look-ahead rejects any `..` sequence anywhere.
 */
export const CLOUDINARY_PUBLIC_ID_PATTERN = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9_\-/.]*$/;

/** Max stored length of an image URL or provider id. Must match the columns. */
export const MAX_IMAGE_URL_LENGTH = 500;
export const MAX_PUBLIC_ID_LENGTH = 255;

/**
 * An image that can actually be rendered: an absolute `http(s)` URL.
 *
 * Saved as an allow-list of two schemes rather than "any string" so that a
 * typo, a `data:` blob, or a `javascript:` URL cannot be persisted as a product
 * photo and then handed to the storefront. A relative path is rejected too —
 * the API and the storefront are different origins, so there is nothing a
 * relative path could resolve against.
 */
export function IsImageUrl(): PropertyDecorator {
  return applyDecorators(
    IsString({ message: 'رابط الصورة يجب أن يكون نصاً' }),
    MaxLength(MAX_IMAGE_URL_LENGTH, { message: 'رابط الصورة طويل جداً (الحد 500 حرف)' }),
    IsUrl(
      { require_protocol: true, protocols: ['http', 'https'], require_host: true },
      { message: 'رابط الصورة غير صالح — استخدم رابطاً كاملاً يبدأ بـ https://' },
    ),
  );
}

/**
 * A Cloudinary public id, optionally at all (the field is marked `@IsOptional()`
 * by its caller, which is what a pasted external URL deliberately has none of).
 */
export function IsCloudinaryPublicId(): PropertyDecorator {
  return applyDecorators(
    IsString({ message: 'معرّف الصورة يجب أن يكون نصاً' }),
    MaxLength(MAX_PUBLIC_ID_LENGTH, { message: 'معرّف الصورة طويل جداً (الحد 255 حرف)' }),
    Matches(CLOUDINARY_PUBLIC_ID_PATTERN, { message: 'معرّف الصورة غير صالح' }),
  );
}
