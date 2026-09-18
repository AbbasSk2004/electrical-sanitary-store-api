import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { Request } from 'express';
import { ExtractJwt, Strategy } from 'passport-jwt';

import { AdminJwtPayload } from '../../common/types/authenticated-admin.type';
import { PrismaService } from '../../prisma/prisma.service';
import { JWT_STRATEGY_NAME } from '../auth.constants';

/**
 * Verifies the admin session token.
 *
 * Two decisions worth understanding:
 *
 * 1. **The token is read from a cookie and nowhere else.** There is no
 *    `Authorization: Bearer` extractor. That is intentional: supporting a header
 *    too would mean the token could be handed to client JavaScript, which is
 *    exactly what the HttpOnly cookie exists to prevent. One source, one rule.
 *
 * 2. **`validate()` re-checks the database.** A signature proves the token was
 *    issued by us; it does not prove the account still exists or is still
 *    active. Re-reading the row costs one indexed lookup and makes
 *    "deactivate the admin" take effect immediately, without waiting for a
 *    cookie to expire.
 */
@Injectable()
export class AdminJwtStrategy extends PassportStrategy(Strategy, JWT_STRATEGY_NAME) {
  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    const cookieName = config.getOrThrow<string>('cookie.name');

    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        (request: Request): string | null => {
          const cookies = request?.cookies as Record<string, string> | undefined;
          return cookies?.[cookieName] ?? null;
        },
      ]),
      ignoreExpiration: false,
      secretOrKey: config.getOrThrow<string>('jwt.secret'),
    });
  }

  async validate(payload: AdminJwtPayload): Promise<Express.User> {
    if (!payload?.sub) {
      throw new UnauthorizedException('الجلسة غير صالحة');
    }

    const admin = await this.prisma.admin.findUnique({
      where: { id: payload.sub },
      select: { id: true, username: true, isActive: true },
    });

    if (!admin || !admin.isActive) {
      throw new UnauthorizedException('الجلسة لم تعد صالحة');
    }

    return { id: admin.id, username: admin.username };
  }
}
