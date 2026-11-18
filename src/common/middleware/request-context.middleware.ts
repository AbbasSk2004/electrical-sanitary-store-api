/**
 * Adds a correlation id to every request and writes one access line when it ends.
 *
 * ## Why middleware and not an interceptor
 *
 * A Nest interceptor only runs after all guards. The failures that are hardest to
 * debug — a 401 from the auth guard, a 403 from CSRF, a 429 from the throttler —
 * never reach an interceptor, so an interceptor-based logger would be silent on
 * exactly the requests support is asked about. A middleware is registered before
 * the guard chain, and its `finish` listener runs after the response is written,
 * so it sees the final status code of every outcome, filters included.
 *
 * ## What is deliberately not logged
 *
 * Only method, path (no query string), status, duration and the id. Never a
 * header, cookie, body or search term: a query string can carry a customer's
 * name and a body carries prices and notes. `requestId` is a random UUID and is
 * safe to show the owner when something fails.
 */

import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';

/** Response header carrying the correlation id, for the browser and for logs. */
export const REQUEST_ID_HEADER = 'x-request-id';

/**
 * Paths that are polled by infrastructure on a schedule. Logging each probe at
 * `log` level would bury real traffic; a failing probe still logs.
 */
const QUIET_PATHS = new Set(['/api/health', '/api/ready']);

/**
 * Shape a client-supplied id must have to be trusted into a log line. Anything
 * else is replaced with a fresh UUID — an id is echoed into logs and a response
 * header, so it must not be able to carry newlines or arbitrary text.
 */
const INCOMING_ID_PATTERN = /^[A-Za-z0-9._-]{8,128}$/;

const logger = new Logger('HTTP');

export function requestContextMiddleware(
  request: Request,
  response: Response,
  next: NextFunction,
): void {
  const header = request.headers[REQUEST_ID_HEADER];
  const incoming = Array.isArray(header) ? header[0] : header;

  const requestId = incoming && INCOMING_ID_PATTERN.test(incoming) ? incoming : randomUUID();

  request.requestId = requestId;
  response.setHeader(REQUEST_ID_HEADER, requestId);

  const startedAt = Date.now();
  // `originalUrl` is the full path as received; the query string is dropped
  // before it reaches a log file.
  const path = (request.originalUrl ?? request.url).split('?')[0];

  response.on('finish', () => {
    const line = `${request.method} ${path} ${response.statusCode} ${Date.now() - startedAt}ms rid=${requestId}`;

    if (QUIET_PATHS.has(path) && response.statusCode < 400) {
      logger.debug(line);
      return;
    }

    logger.log(line);
  });

  next();
}
