/**
 * The correlation id attached to every request by `requestContextMiddleware`.
 *
 * Declared on Express's `Request` so the exception filter can put the same id in
 * an error response that the access log printed, without a cast.
 */
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Generated (or forwarded) per request; never user data. */
      requestId?: string;
    }
  }
}

export {};
