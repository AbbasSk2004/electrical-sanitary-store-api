import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

import { toNumberOrUndefined, trimOrUndefined } from '../../common/utils/transform.util';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class CreateCategoryDto {
  @Transform(trim)
  @IsString({ message: 'الاسم يجب أن يكون نصاً' })
  // Rejects a name that is empty or only whitespace — the `Transform` above has
  // already trimmed it, so `"   "` arrives here as `""`.
  @IsNotEmpty({ message: 'الاسم مطلوب' })
  @MaxLength(100, { message: 'الاسم طويل جداً (الحد 100 حرف)' })
  name!: string;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(2000, { message: 'الوصف طويل جداً (الحد 2000 حرف)' })
  description?: string;

  /** Optional category image. Images are stored in object storage; only the URL is persisted. */
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(500, { message: 'رابط الصورة طويل جداً (الحد 500 حرف)' })
  imageUrl?: string;

  /** Sets the display order on the storefront; lower comes first. */
  @IsOptional()
  @Transform(toNumberOrUndefined)
  @IsInt({ message: 'يجب أن يكون ترتيب العرض عدداً صحيحاً' })
  @Min(0, { message: 'الحد الأدنى لترتيب العرض صفر' })
  sortOrder?: number;

  @IsOptional()
  @IsBoolean({ message: 'حالة التفعيل يجب أن تكون صحيحاً أو خاطئاً' })
  isActive?: boolean;
}
