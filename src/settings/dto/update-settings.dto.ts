import { Transform } from 'class-transformer';
import { IsInt, IsOptional, IsString, Matches, MaxLength, Min, ValidateIf } from 'class-validator';

import { IsCloudinaryPublicId, IsImageUrl } from '../../common/validators/image.decorator';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/**
 * Partial store settings update.
 *
 * Every field is optional: the admin form saves the whole object, but a future
 * targeted update must not be forced to resend everything.
 *
 * Empty strings are *allowed* and mean "clear this value". That matters — the
 * owner must be able to remove a phone number or logo, and a validation rule
 * that only accepts well-formed values would make clearing impossible.
 */
export class UpdateSettingsDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(120, { message: 'اسم المتجر طويل جداً (الحد 120 حرف)' })
  storeName?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(160, { message: 'الشعار المختصر طويل جداً (الحد 160 حرف)' })
  tagline?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000, { message: 'الوصف طويل جداً (الحد 2000 حرف)' })
  description?: string;

  @IsOptional()
  @Transform(trim)
  @ValidateIf((_object, value: unknown) => value !== '')
  @IsImageUrl()
  logoUrl?: string;

  /**
   * Cloudinary `public_id` of the logo being saved.
   *
   * Sent alongside `logoUrl` so the API knows whether the previous logo was an
   * asset it owns (and may delete when replaced) or an external URL it must leave
   * alone. An empty value means "this logo is not ours" — which is what a
   * hand-typed URL is.
   */
  @IsOptional()
  @Transform(trim)
  @ValidateIf((_object, value: unknown) => value !== '')
  @IsCloudinaryPublicId()
  logoPublicId?: string;

  /**
   * WhatsApp number in international format, digits only (no `+`, spaces or dashes).
   *
   * Digits only because this value is interpolated into a `wa.me/` link, where
   * any punctuation produces a broken link that silently fails to open a chat.
   */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Matches(/^$|^\d{7,15}$/, {
    message: 'رقم واتساب يجب أن يتكون من 7 إلى 15 رقماً مع رمز الدولة، مثل 96170123456 (أرقام فقط)',
  })
  whatsappNumber?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(30, { message: 'الهاتف طويل جداً (الحد 30 حرف)' })
  phone?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(160, { message: 'البريد الإلكتروني طويل جداً (الحد 160 حرف)' })
  email?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300, { message: 'العنوان طويل جداً (الحد 300 حرف)' })
  address?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200, { message: 'ساعات العمل طويلة جداً (الحد 200 حرف)' })
  openingHours?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @Matches(/^$|^[A-Z]{3}$/, { message: 'رمز العملة يجب أن يكون مكوناً من 3 أحرف، مثل USD' })
  currencyCode?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(5, { message: 'رمز العملة المكتوب طويل جداً (الحد 5 حرف)' })
  currencySymbol?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  socialFacebook?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  socialInstagram?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() !== '' ? Number(value) : value,
  )
  @IsInt({ message: 'يجب أن يكون حد إعادة الطلب الافتراضي عدداً صحيحاً' })
  @Min(0, { message: 'الحد الأدنى لحد إعادة الطلب الافتراضي صفر' })
  defaultMinimumStock?: number;
}
