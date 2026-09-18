import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';

import { normalizeUsername } from '../username.util';

/**
 * Login input.
 *
 * Deliberately permissive about password *shape*: length and complexity rules
 * belong where a password is set, not where one is checked. Rejecting a short
 * password here would leak the policy and lock out anyone whose password predates
 * it. `MaxLength` exists to bound work — bcrypt only reads the first 72 bytes
 * anyway, and an unbounded body is an easy way to burn CPU.
 */
export class LoginDto {
  /** Trimmed and lower-cased, so `" Owner "` signs in as `owner`. */
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? normalizeUsername(value) : value,
  )
  @IsString({ message: 'اسم المستخدم يجب أن يكون نصاً' })
  @IsNotEmpty({ message: 'اسم المستخدم مطلوب' })
  @MaxLength(60, { message: 'اسم المستخدم طويل جداً (الحد 60 حرف)' })
  username!: string;

  @IsString({ message: 'كلمة المرور يجب أن تكون نصاً' })
  @IsNotEmpty({ message: 'كلمة المرور مطلوبة' })
  @MinLength(1, { message: 'كلمة المرور مطلوبة' })
  @MaxLength(128, { message: 'كلمة المرور طويلة جداً (الحد 128 حرف)' })
  password!: string;
}
