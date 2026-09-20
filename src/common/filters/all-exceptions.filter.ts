import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';

import { ErrorEnvelope } from './error-envelope.interface';

/**
 * The single place where errors become HTTP responses.
 *
 * Three jobs:
 *   1. Guarantee one error shape for the whole API, mirroring the success
 *      envelope so the frontend never has to branch on parsing.
 *   2. Translate the database errors that callers can actually do something
 *      about (a duplicate slug, a missing related row) into honest 4xx codes
 *      instead of a blanket 500. Anything else is a bug and stays a 500.
 *   3. Log enough to debug, expose little enough to be safe: in production an
 *      unexpected error returns a generic message and the stack stays in the
 *      server log. Raw Prisma errors and stack traces are never sent to a client.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const response = context.getResponse<Response>();
    const request = context.getRequest<Request>();

    const { status, message, errors } = this.describe(exception, request);

    const body: ErrorEnvelope = {
      success: false,
      statusCode: status,
      message,
      ...(errors ? { errors } : {}),
      path: request.url,
      timestamp: new Date().toISOString(),
      requestId: request.requestId ?? 'unknown',
    };

    response.status(status).json(body);
  }

  /**
   * The request line as it is safe to log: path only.
   *
   * A query string is attacker- and user-controlled text and can carry a customer
   * name or a search term, so it never reaches a log file — the same rule the
   * access logger follows.
   */
  private logPath(request: Request): string {
    return (request.originalUrl ?? request.url).split('?')[0];
  }

  private describe(
    exception: unknown,
    request: Request,
  ): { status: number; message: string; errors?: Record<string, string[]> } {
    if (exception instanceof HttpException) {
      return this.fromHttpException(exception);
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      return this.fromPrismaError(exception, request);
    }

    this.logger.error(
      `Unhandled error on ${request.method} ${this.logPath(request)} rid=${request.requestId ?? 'unknown'}`,
      exception instanceof Error ? exception.stack : String(exception),
    );

    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'Something went wrong on the server. Please try again.',
    };
  }

  private fromHttpException(exception: HttpException): {
    status: number;
    message: string;
    errors?: Record<string, string[]>;
  } {
    const status = exception.getStatus();
    const payload = exception.getResponse() as
      string | { message?: string | string[]; errors?: Record<string, string[]> };

    if (typeof payload === 'string') {
      return { status, message: payload };
    }

    // The validation pipe sends field-level messages in `errors`.
    if (payload.errors) {
      return {
        status,
        message: Array.isArray(payload.message)
          ? 'Validation failed'
          : (payload.message ?? 'Validation failed'),
        errors: payload.errors,
      };
    }

    if (Array.isArray(payload.message)) {
      // class-validator output that was not shaped by our pipe.
      return { status, message: payload.message.join(', ') };
    }

    return { status, message: payload.message ?? exception.message };
  }

  private fromPrismaError(
    exception: Prisma.PrismaClientKnownRequestError,
    request: Request,
  ): { status: number; message: string } {
    switch (exception.code) {
      case 'P2002': {
        const target = this.prismaTarget(exception);
        return {
          status: HttpStatus.CONFLICT,
          message: target
            ? `A record with this ${target} already exists.`
            : 'A record with these details already exists.',
        };
      }
      case 'P2003': {
        return {
          status: HttpStatus.CONFLICT,
          message:
            'This record is referenced by other data and cannot be changed or removed. ' +
            'Deactivate it instead.',
        };
      }
      case 'P2025': {
        return { status: HttpStatus.NOT_FOUND, message: 'The requested record was not found.' };
      }
      case 'P2000': {
        return {
          status: HttpStatus.BAD_REQUEST,
          message: 'One of the provided values is too long.',
        };
      }
      case 'P2028': {
        // The database took longer than the transaction budget allowed. The
        // statement ran under a held-open transaction and was rolled back, so
        // nothing partial was written. A timeout is our dependency responding
        // too slowly, not a client mistake — 503 says so, where a 500 would read
        // as a bug in the request. The detail (which is volume, not content) is
        // logged with the correlation id so a recurrence is traceable.
        this.logger.error(
          `Database transaction timed out on ${request.method} ${this.logPath(request)} ` +
            `rid=${request.requestId ?? 'unknown'}: ${exception.message}`,
        );
        return {
          status: HttpStatus.SERVICE_UNAVAILABLE,
          message: 'The database took too long to respond. Nothing was saved — please try again.',
        };
      }
      default: {
        this.logger.error(
          `Prisma error ${exception.code} on ${request.method} ${this.logPath(request)} ` +
            `rid=${request.requestId ?? 'unknown'}: ${exception.message}`,
        );
        return {
          status: HttpStatus.INTERNAL_SERVER_ERROR,
          message: 'A database error occurred. Please try again.',
        };
      }
    }
  }

  private prismaTarget(exception: Prisma.PrismaClientKnownRequestError): string | undefined {
    const target = exception.meta?.target;
    if (Array.isArray(target)) {
      return target.join(', ');
    }
    return typeof target === 'string' ? target : undefined;
  }
}
