import { Transform } from 'class-transformer';
import { IsBoolean, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { toBooleanOrUndefined, trimOrUndefined } from '../../common/utils/transform.util';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class CreateSupplierDto {
  @Transform(trim)
  @IsString({ message: 'الاسم يجب أن يكون نصاً' })
  @IsNotEmpty({ message: 'الاسم مطلوب' })
  @MaxLength(150, { message: 'الاسم طويل جداً (الحد 150 حرف)' })
  name!: string;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(30, { message: 'الهاتف طويل جداً (الحد 30 حرف)' })
  phone?: string;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(300, { message: 'العنوان طويل جداً (الحد 300 حرف)' })
  address?: string;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(1000, { message: 'الملاحظات طويلة جداً (الحد 1000 حرف)' })
  notes?: string;

  @IsOptional()
  @IsBoolean({ message: 'حالة التفعيل يجب أن تكون صحيحاً أو خاطئاً' })
  isActive?: boolean;
}

export class UpdateSupplierDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'الاسم مطلوب' })
  @MaxLength(150)
  name?: string;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(30)
  phone?: string;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(300)
  address?: string;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(1000)
  notes?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ListSuppliersQueryDto extends PaginationQueryDto {
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(150)
  search?: string;

  @IsOptional()
  @Transform(toBooleanOrUndefined)
  @IsBoolean()
  isActive?: boolean;
}
