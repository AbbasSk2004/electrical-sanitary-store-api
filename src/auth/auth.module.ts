import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtSignOptions } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ThrottlerModule } from '@nestjs/throttler';

import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AdminJwtStrategy } from './strategies/admin-jwt.strategy';

/**
 * Authentication for the single owner account.
 *
 * Three collaborators, each with one responsibility:
 *   • `AuthService`      — credential verification, session minting, hashing.
 *   • `AdminJwtStrategy` — how a cookie becomes `req.user`.
 *   • `AuthController`   — HTTP surface and cookie plumbing.
 *
 * `ThrottlerModule` is configured here with the *login* limits and is applied
 * only to the login route. No other endpoint in the system accepts a password,
 * so no other endpoint needs brute-force protection.
 */
@Module({
  imports: [
    PassportModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('jwt.secret'),
        signOptions: {
          // `expiresIn` is typed as a template-literal union by jsonwebtoken's
          // types; our validated value is a plain string such as `7d`.
          expiresIn: config.getOrThrow<string>('jwt.expiresIn') as JwtSignOptions['expiresIn'],
        },
      }),
    }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        throttlers: [
          {
            // Throttler v5+ expects milliseconds.
            ttl: config.getOrThrow<number>('loginThrottle.ttlSeconds') * 1000,
            limit: config.getOrThrow<number>('loginThrottle.limit'),
          },
        ],
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, AdminJwtStrategy],
  exports: [AuthService],
})
export class AuthModule {}
