import { PartialType } from '@nestjs/swagger';

import { CreateCategoryDto } from './create-category.dto';

/**
 * Every field optional — a PATCH sends only what changed.
 * `PartialType` keeps the Swagger schema and the validation rules in step, so the
 * "name is required" style checks from `CreateCategoryDto` still apply whenever a
 * name *is* supplied.
 */
export class UpdateCategoryDto extends PartialType(CreateCategoryDto) {}
