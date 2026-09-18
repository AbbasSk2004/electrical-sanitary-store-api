import { ValidationError } from 'class-validator';

/**
 * Flatten class-validator's nested error tree into
 * `{ "items.0.quantity": ["quantity must be a positive integer"] }`.
 *
 * Response errors carry the *request path* of the failing field rather than a
 * human sentence, because the frontend maps them straight onto form inputs.
 * A flat map is what React Hook Form's `setError` wants.
 */
export function flattenValidationErrors(
  errors: ValidationError[],
  parentPath = '',
): Record<string, string[]> {
  const flattened: Record<string, string[]> = {};

  for (const error of errors) {
    const path = parentPath ? `${parentPath}.${error.property}` : error.property;

    if (error.constraints) {
      flattened[path] = Object.values(error.constraints);
    }

    if (error.children && error.children.length > 0) {
      // Arrays appear in the tree as children keyed by their index.
      Object.assign(flattened, flattenValidationErrors(error.children, path));
    }
  }

  return flattened;
}
