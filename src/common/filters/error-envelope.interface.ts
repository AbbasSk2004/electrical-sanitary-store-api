/**
 * Error responses mirror the success envelope, so the frontend has exactly two
 * shapes to understand and never has to guess whether `data` or `message`
 * carries the payload.
 */
export interface ErrorEnvelope {
  success: false;
  statusCode: number;
  message: string;
  /**
   * Field-level validation messages, keyed by request path
   * (e.g. `{ "items.0.quantity": ["quantity must be a positive integer"] }`).
   * Present only for validation failures, so a form can highlight the exact input.
   */
  errors?: Record<string, string[]>;
  /** Request path, useful when reading logs. */
  path: string;
  timestamp: string;
  /**
   * Correlation id for this request, also printed in the server's access and
   * error logs. Safe to show: it is a random UUID, never a credential.
   */
  requestId: string;
}
