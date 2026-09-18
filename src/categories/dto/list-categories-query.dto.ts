import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination.dto';

export class ListCategoriesQueryDto extends PaginationQueryDto {
  /** Case-insensitive match on name or slug. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(100)
  search?: string;

  /** `true` / `false` as strings, converted so `?isActive=false` really means false. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === 'true') return true;
    if (value === 'false') return false;
    return value;
  })
  @IsBoolean({ message: 'حالة التفعيل يجب أن تكون صحيحاً أو خاطئاً' })
  isActive?: boolean;
}
