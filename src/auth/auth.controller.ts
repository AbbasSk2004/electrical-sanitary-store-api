import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { CookieOptions, Request, Response } from 'express';

import { CurrentAdmin } from '../common/decorators/current-admin.decorator';
import { Public } from '../common/decorators/public.decorator';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { SkipCsrf } from '../common/decorators/skip-csrf.decorator';
import { randomToken } from '../common/utils/crypto.util';
import { AuthService } from './auth.service';
import { AdminProfile, IssuedSession } from './dto/admin-profile.dto';
import { LoginDto } from './dto/login.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';

/**
 * Session endpoints.
 *
 * ## Cookie strategy
 *
 * The session JWT is delivered as an **HttpOnly** cookie (`admin_session`):
 *
 *   HttpOnly  — JavaScript cannot read it, so an XSS bug cannot exfiltrate a
 *               session. The token is never placed in localStorage, in
 *               sessionStorage, or in a response body.
 *   Secure    — set in production; the cookie never travels over plain HTTP.
 *   SameSite=Lax — the cookie is withheld from cross-site POSTs. `Lax` rather
 *               than `Strict` so that following a bookmark into the admin area
 *               still presents a session; `Strict` would drop the cookie on the
 *               first top-level navigation and bounce the owner to the login page
 *               for no security gain, given the CSRF layers described below.
 *   Path=/    — one cookie, no path confusion.
 *
 * ## Why Lax is enough *here*
 *
 * `Lax` works because the admin UI and this API are expected to live on the same
 * registrable domain (`shop.com` + `api.shop.com`, or two ports on localhost):
 * they are same-site, so the cookie is sent on the API's XHR requests. If they
 * were ever deployed on genuinely different sites, `SameSite=None; Secure` would
 * be required — and that would make the CSRF token below load-bearing rather
 * than mere defence in depth. See `backend/README.md` → Authentication.
 *
 * Two further layers always apply (see `CsrfGuard`):
 *   • the `Origin` must be in `CORS_ORIGINS`;
 *   • mutating requests must echo the `admin_csrf` cookie back in `X-CSRF-Token`.
 */
@ApiTags('Admin · Auth')
@Controller('admin/auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService,
  ) {}

  @Post('login')
  @Public()
  @SkipCsrf()
  // Rate limiting only matters on the one route that accepts a password.
  // A brute-force attempt hits the throttle long before bcrypt becomes the
  // bottleneck. The window and limit come from THROTTLE_LOGIN_* (see .env.example).
  @UseGuards(ThrottlerGuard)
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Signed in successfully')
  @ApiOperation({ summary: 'Sign in as the store owner and receive a session cookie' })
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AdminProfile> {
    const profile = await this.auth.validateCredentials(dto);
    const session = await this.auth.issueSession(profile);

    this.writeSessionCookies(response, session);
    await this.auth.recordLogin(profile.id);

    // Only non-secret fields leave this method — never the password hash.
    return profile;
  }

  @Get('me')
  @ResponseMessage('Session is valid')
  @ApiOperation({ summary: 'Return the signed-in owner, or 401 when there is no valid session' })
  async me(
    @CurrentAdmin() admin: Express.User,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AdminProfile> {
    // Self-healing: if the browser lost the CSRF cookie (cleared cookies by
    // hand, private window restore, storage eviction) but still holds a valid
    // session, hand out a fresh token instead of leaving the UI unable to save.
    if (!this.hasCsrfCookie(request)) {
      this.writeCsrfCookie(response, randomToken());
    }

    return this.auth.getProfile(admin.id);
  }

  @Patch('profile')
  @ResponseMessage('Profile updated successfully')
  @ApiOperation({
    summary: "Update the signed-in owner's username and/or password",
  })
  async updateProfile(
    @CurrentAdmin() admin: Express.User,
    @Body() dto: UpdateProfileDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AdminProfile> {
    const profile = await this.auth.updateProfile(admin.id, dto);

    // The token carries the username, so a rename would leave it naming an account
    // that no longer exists under that name. Re-issuing keeps the cookie and the row
    // in step and rotates the CSRF token with it. The owner stays signed in: this is
    // the existing session mechanism, not a second token, and no re-login is pushed
    // on someone who has just proved they are the owner by typing their password.
    const session = await this.auth.issueSession(profile);
    this.writeSessionCookies(response, session);

    return profile;
  }

  @Post('logout')
  @Public()
  // A forced sign-out carries no data risk, and the Origin check above still
  // rejects the cross-site attempt — so the token requirement is deliberately
  // waived here. That keeps logout working even if the CSRF cookie is gone,
  // which is exactly when a user most wants to sign out.
  @SkipCsrf()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Signed out successfully')
  @ApiOperation({ summary: 'Clear the session cookie' })
  logout(@Res({ passthrough: true }) response: Response): { signedOut: boolean } {
    const sessionOptions = this.baseCookieOptions();
    const csrfOptions = { ...sessionOptions, httpOnly: false };

    // Options must match those used when setting the cookie, or the browser
    // keeps it. `maxAge` is omitted so the cookie is removed, not expired.
    response.clearCookie(this.config.getOrThrow<string>('cookie.name'), sessionOptions);
    response.clearCookie(this.config.getOrThrow<string>('cookie.csrfCookieName'), csrfOptions);

    return { signedOut: true };
  }

  private hasCsrfCookie(request: Request): boolean {
    const cookies = request.cookies as Record<string, string> | undefined;
    return Boolean(cookies?.[this.config.getOrThrow<string>('cookie.csrfCookieName')]);
  }

  private writeSessionCookies(response: Response, session: IssuedSession): void {
    response.cookie(this.config.getOrThrow<string>('cookie.name'), session.accessToken, {
      ...this.baseCookieOptions(),
      httpOnly: true,
    });

    this.writeCsrfCookie(response, session.csrfToken);
  }

  /**
   * The CSRF cookie is intentionally readable by JavaScript: the double-submit
   * pattern requires the client to echo it in a header. It grants no authority
   * on its own — an attacker who can read it is already same-origin.
   */
  private writeCsrfCookie(response: Response, token: string): void {
    response.cookie(this.config.getOrThrow<string>('cookie.csrfCookieName'), token, {
      ...this.baseCookieOptions(),
      httpOnly: false,
    });
  }

  private baseCookieOptions(): CookieOptions {
    return {
      secure: this.config.getOrThrow<boolean>('cookie.secure'),
      sameSite: this.config.getOrThrow<string>('cookie.sameSite') as CookieOptions['sameSite'],
      domain: this.config.get('cookie.domain'),
      path: this.config.getOrThrow<string>('cookie.path'),
      maxAge: this.config.getOrThrow<number>('cookie.maxAgeMs'),
    };
  }
}
