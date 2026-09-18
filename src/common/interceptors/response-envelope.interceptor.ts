import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

import { RESPONSE_MESSAGE_KEY } from '../decorators/response-message.decorator';

/** Every successful response from this API has exactly this shape. */
export interface SuccessEnvelope<T> {
  success: true;
  message: string;
  data: T;
}

const FALLBACK_MESSAGE = 'Request successful';

/**
 * Wraps successful handler results in a predictable envelope.
 *
 * One shape for every success response means the frontend has a single parsing
 * path and no endpoint can quietly invent its own convention. The message comes
 * from `@ResponseMessage()` so that "Product created successfully" is declared
 * next to the handler it describes.
 */
@Injectable()
export class ResponseEnvelopeInterceptor<T> implements NestInterceptor<T, SuccessEnvelope<T>> {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler<T>): Observable<SuccessEnvelope<T>> {
    const message =
      this.reflector.getAllAndOverride<string>(RESPONSE_MESSAGE_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? FALLBACK_MESSAGE;

    return next.handle().pipe(
      map((data) => ({
        success: true as const,
        message,
        data,
      })),
    );
  }
}
