/**
 * The shape of `req.user` inside this API.
 *
 * Declared on Express's `User` interface so `@CurrentAdmin()` is typed without a
 * cast anywhere in the codebase, and so the JWT strategy and the controllers
 * cannot drift apart.
 */
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface User {
      /** `admins.id` */
      id: string;
      /** `admins.username` */
      username: string;
    }
  }
}

/** The signed payload carried inside the admin session JWT. */
export interface AdminJwtPayload {
  /** Subject — the admin's id. */
  sub: string;
  /** Username, for display only; never used for authorization decisions. */
  username: string;
}

export {};
