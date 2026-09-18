import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { MoneyField } from '../../common/validators/money.decorator';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class CreateExpenseCategoryDto {
  @Transform(trim)
  @IsString({ message: 'الاسم يجب أن يكون نصاً' })
  @MinLength(2, { message: 'الاسم قصير جداً (الحد الأدنى 2 حرف)' })
  @MaxLength(100, { message: 'الاسم طويل جداً (الحد 100 حرف)' })
  name!: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateExpenseCategoryDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateExpenseDto {
  @IsUUID('4', { message: 'تصنيف المصروف غير صالح' })
  expenseCategoryId!: string;

  @MoneyField()
  amount!: string;

  @Transform(trim)
  @IsString({ message: 'الوصف يجب أن يكون نصاً' })
  @MinLength(2, { message: 'الوصف قصير جداً (الحد الأدنى 2 حرف)' })
  @MaxLength(300, { message: 'الوصف طويل جداً (الحد 300 حرف)' })
  description!: string;

  @IsISO8601({ strict: true }, { message: 'تاريخ المصروف يجب أن يكون بتنسيق ISO-8601' })
  expenseDate!: string;
}

export class UpdateExpenseDto {
  @IsOptional()
  @IsUUID('4', { message: 'تصنيف المصروف غير صالح' })
  expenseCategoryId?: string;

  @IsOptional()
  @MoneyField()
  amount?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(300)
  description?: string;

  @IsOptional()
  @IsISO8601({ strict: true }, { message: 'تاريخ المصروف يجب أن يكون بتنسيق ISO-8601' })
  expenseDate?: string;
}

export class ListExpensesQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsUUID('4', { message: 'تصنيف المصروف غير صالح' })
  expenseCategoryId?: string;

  @IsOptional()
  @IsISO8601({ strict: true }, { message: 'تاريخ البداية يجب أن يكون بتنسيق ISO-8601' })
  from?: string;

  @IsOptional()
  @IsISO8601({ strict: true }, { message: 'تاريخ النهاية يجب أن يكون بتنسيق ISO-8601' })
  to?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  search?: string;
}
