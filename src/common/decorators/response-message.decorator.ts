import { SetMetadata } from '@nestjs/common';

export const RESPONSE_MESSAGE_KEY = 'responseMessage';

/**
 * Sets the human-readable `message` of the success envelope for a handler.
 *
 *   @ResponseMessage('Product created successfully')
 *
 * Without it the interceptor falls back to a generic message, so responses are
 * always well-formed — the frontend never has to guess.
 */
export const ResponseMessage = (message: string) => SetMetadata(RESPONSE_MESSAGE_KEY, message);
