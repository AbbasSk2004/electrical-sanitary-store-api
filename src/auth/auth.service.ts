import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService, JwtSignOptions } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';

import { PrismaService } from '../prisma/prisma.service';
import { AdminJwtPayload } from '../common/types/authenticated-admin.type';
import { randomToken } from '../common/utils/crypto.util';
import {
  BCRYPT_ROUNDS,
  DUMMY_PASSWORD_HASH,
  GENERIC_LOGIN_FAILURE_MESSAGE,
} from './auth.constants';
import { AdminProfile, IssuedSession } from './dto/admin-profile.dto';
import { LoginDto } from './dto/login.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';

/**
 * All authentication logic lives here; the controller only moves cookies around.
 *
 * There is exactly one admin account and no role system, so this service does
 * three things and nothing else: verify credentials, mint a session, and hash
 * passwords when the owner's credentials are seeded or rotated.
 */
@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Verify a username/password pair.
   *
   * Every failure — unknown user, wrong password, deactivated account — raises
   * the *same* message and status, after the *same* amount of work, so the
   * response cannot be used to discover whether a username exists.
   */
  async validateCredentials(dto: LoginDto): Promise<AdminProfile> {
    const admin = await this.prisma.admin.findUnique({
      where: { username: dto.username },
      select: { id: true, username: true, passwordHash: true, isActive: true, lastLoginAt: true },
    });

    // Always run a comparison, even when no row matched (see DUMMY_PASSWORD_HASH).
    const passwordMatches = await bcrypt.compare(
      dto.password,
      admin?.passwordHash ?? DUMMY_PASSWORD_HASH,
    );

    if (!admin || !admin.isActive || !passwordMatches) {
      throw new UnauthorizedException(GENERIC_LOGIN_FAILURE_MESSAGE);
    }

    return { id: admin.id, username: admin.username, lastLoginAt: admin.lastLoginAt };
  }

  /**
   * Issue a session for an already-verified admin.
   *
   * The JWT carries only a subject and a username: no roles, no permissions,
   * nothing that would go stale if the account changes. Authorization for this
   * system is binary — you are the owner or you are nobody — so the token does
   * not need to describe anything else.
   */
  async issueSession(profile: AdminProfile): Promise<IssuedSession> {
    const payload: AdminJwtPayload = { sub: profile.id, username: profile.username };

    const accessToken = await this.jwt.signAsync(payload, {
      secret: this.config.getOrThrow<string>('jwt.secret'),
      // jsonwebtoken types `expiresIn` as a template-literal union; our value is
      // a validated string such as `7d`.
      expiresIn: this.config.getOrThrow<string>('jwt.expiresIn') as JwtSignOptions['expiresIn'],
    });

    return {
      accessToken,
      csrfToken: randomToken(),
      profile,
    };
  }

  /** Record the successful sign-in. Never blocks the response path on failure. */
  async recordLogin(adminId: string): Promise<void> {
    await this.prisma.admin.update({
      where: { id: adminId },
      data: { lastLoginAt: new Date() },
    });
  }

  /** Hash a password for storage. Used by the seed script and credential rotation. */
  hashPassword(plainText: string): Promise<string> {
    return bcrypt.hash(plainText, BCRYPT_ROUNDS);
  }

  /** Re-read the profile so `me` always reflects the current database state. */
  async getProfile(adminId: string): Promise<AdminProfile> {
    const admin = await this.prisma.admin.findUnique({
      where: { id: adminId },
      select: { id: true, username: true, lastLoginAt: true },
    });

    if (!admin) {
      // The account was deleted while a valid cookie was still in the browser.
      throw new UnauthorizedException('الجلسة لم تعد صالحة');
    }

    return admin;
  }

  /**
   * Update the signed-in owner's username and/or password.
   *
   * The account is identified by the id the guard extracted from the session
   * cookie, never by anything in the body, so there is no field a client could set
   * to reach a different record — and no endpoint that manages accounts, because
   * this system has exactly one.
   *
   * Changing the password requires the current one. A valid session proves that this
   * browser signed in at some point, not who is holding it; without the re-check, an
   * unattended unlocked screen would be enough to seize the account permanently.
   *
   * The failure messages here are specific, unlike on the login route. That is safe
   * because reaching this method already required a valid session: the caller is the
   * owner, and the only thing a vague message would do is make a typo take longer to
   * diagnose.
   */
  async updateProfile(adminId: string, dto: UpdateProfileDto): Promise<AdminProfile> {
    const admin = await this.prisma.admin.findUnique({
      where: { id: adminId },
      select: { id: true, username: true, passwordHash: true, isActive: true },
    });

    if (!admin || !admin.isActive) {
      throw new UnauthorizedException('الجلسة لم تعد صالحة');
    }

    const data: { username?: string; passwordHash?: string } = {};

    if (dto.username !== undefined && dto.username !== admin.username) {
      const taken = await this.prisma.admin.findUnique({
        where: { username: dto.username },
        select: { id: true },
      });

      if (taken) {
        throw new ConflictException({
          message: 'اسم المستخدم هذا مستخدم بالفعل',
          errors: { username: ['اسم المستخدم هذا مستخدم بالفعل — اختر اسماً آخر.'] },
        });
      }

      data.username = dto.username;
    }

    if (dto.newPassword !== undefined) {
      if (dto.currentPassword === undefined) {
        throw new BadRequestException({
          message: 'كلمة المرور الحالية مطلوبة',
          errors: { currentPassword: ['أدخل كلمة المرور الحالية لتغييرها.'] },
        });
      }

      const currentMatches = await bcrypt.compare(dto.currentPassword, admin.passwordHash);

      if (!currentMatches) {
        throw new BadRequestException({
          message: 'كلمة المرور الحالية غير صحيحة',
          errors: { currentPassword: ['كلمة المرور الحالية غير صحيحة.'] },
        });
      }

      // Same bcrypt mechanism and cost factor as the seed and login paths.
      data.passwordHash = await this.hashPassword(dto.newPassword);
    }

    if (Object.keys(data).length > 0) {
      await this.prisma.admin.update({ where: { id: adminId }, data });
    }

    // Re-read rather than echoing the request back: the response is then built from
    // the row that was actually written, and carries no password hash.
    return this.getProfile(adminId);
  }
}
