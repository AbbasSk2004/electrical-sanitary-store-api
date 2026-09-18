import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

import { normalizeUsername } from '../username.util';

/**
 * An empty string from a form means "this field was left alone", not "set it to
 * nothing". Turning it into `undefined` here is what lets `@IsOptional()` do its job
 * — class-validator skips only `null`/`undefined`, so without this a form that posted
 * `newPassword: ""` would be rejected as too short.
 *
 * Passwords are otherwise passed through untouched: trimming them would silently
 * change a value the owner chose.
 */
const emptyToUndefined = ({ value }: { value: unknown }): unknown =>
  value === '' ? undefined : value;

/**
 * Profile update input for the signed-in owner.
 *
 * Both halves are optional and independent: the owner may rename the account, rotate
 * the password, or do both in one save. An omitted field means "leave it as it is",
 * so no request can blank a username or a password by leaving it out.
 *
 * The username rules are the same as `LoginDto`'s on purpose — one set of rules, one
 * place to change them. A stricter rule here than at login would create an account
 * whose own credentials are refused.
 *
 * The password minimum lives here and nowhere else. `LoginDto` deliberately does not
 * enforce it: a password may predate a policy change, and refusing to *check* a short
 * password would lock the owner out rather than protect anything.
 */
export class UpdateProfileDto {
  /** Trimmed and lower-cased, exactly as login normalises it. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? normalizeUsername(value) : value,
  )
  @IsString({ message: 'اسم المستخدم يجب أن يكون نصاً' })
  @IsNotEmpty({ message: 'اسم المستخدم مطلوب' })
  @MaxLength(60, { message: 'اسم المستخدم طويل جداً (الحد 60 حرف)' })
  username?: string;

  /**
   * The current password, demanded only when a new one is supplied.
   *
   * A session cookie is evidence that this browser signed in at some point, not that
   * the person at the keyboard is the owner. Re-entering the password is what stops an
   * unattended, unlocked screen from becoming a permanent account takeover.
   */
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString({ message: 'كلمة المرور الحالية يجب أن تكون نصاً' })
  @MaxLength(128, { message: 'كلمة المرور طويلة جداً (الحد 128 حرف)' })
  currentPassword?: string;

  @IsOptional()
  @Transform(emptyToUndefined)
  @IsString({ message: 'كلمة المرور الجديدة يجب أن تكون نصاً' })
  @MinLength(8, { message: 'كلمة المرور الجديدة قصيرة جداً (الحد الأدنى 8 أحرف)' })
  @MaxLength(128, { message: 'كلمة المرور الجديدة طويلة جداً (الحد 128 حرف)' })
  newPassword?: string;
}
