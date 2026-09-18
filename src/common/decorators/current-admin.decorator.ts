import { createParamDecorator, ExecutionContext } from '@nestjs/common';

/**
 * Injects the authenticated admin into a handler parameter.
 *
 *   @Get('me')
 *   me(@CurrentAdmin() admin: AuthenticatedAdmin) { ... }
 *
 * The value is populated by `JwtStrategy.validate()` and has already been
 * re-checked against the database (the admin still exists and is still active),
 * so it is safe to trust inside services.
 */
export const CurrentAdmin = createParamDecorator(
  (_data: unknown, context: ExecutionContext): Express.User => {
    const request = context.switchToHttp().getRequest<{ user: Express.User }>();
    return request.user;
  },
);
