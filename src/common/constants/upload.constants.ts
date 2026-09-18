/**
 * Upload limits, defined once.
 *
 * Shared between the environment configuration (which reports them) and the
 * upload pipe (which enforces them), so the documented limit and the enforced
 * limit can never drift apart.
 */

/** 5 MB — comfortably above a phone photo, well below a memory-exhaustion payload. */
export const MAX_IMAGE_UPLOAD_BYTES = 5 * 1024 * 1024;

export const ALLOWED_IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif'];

/** Regex form, for validators that expect a pattern. */
export const ALLOWED_IMAGE_MIME_PATTERN = /^image\/(jpeg|png|webp|avif)$/;
