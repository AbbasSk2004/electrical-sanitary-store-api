import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary, UploadApiResponse } from 'cloudinary';

/** What the caller gets back after a successful upload. */
export interface StoredImage {
  imageUrl: string;
  /** Provider id, kept so the asset can be deleted later. */
  publicId: string;
}

/**
 * Hard ceiling on one provider upload.
 *
 * The image host is a third party: a request it accepts but never answers would
 * otherwise hold a Node socket and an in-flight HTTP request until the platform's
 * timeout, with the owner staring at a spinner. Ten seconds is already generous
 * for a 5 MB image on a domestic connection; past it, failing cleanly is the only
 * useful outcome. Matched by the client-side timeout in `lib/api/admin/uploads.ts`,
 * so neither end waits on the other.
 */
const UPLOAD_TIMEOUT_MS = 10_000;

/**
 * Image storage.
 *
 * Binary image data never goes into MySQL: a product photo is hundreds of
 * kilobytes, the database is the one thing that must stay small and fast to back
 * up, and serving images from the API would put them behind the admin's rate
 * limits and cookie rules for no reason. Files go to Cloudinary, the database
 * only stores a URL and the provider's id.
 *
 * The whole feature is optional. `enabled` is false when the three Cloudinary
 * environment variables are absent, and the API answers with a clear 503 rather
 * than pretending to work. The admin can still attach images by URL, so a store
 * that has not set up Cloudinary is fully usable — just without drag-and-drop
 * uploads.
 */
@Injectable()
export class ImageStorageService {
  private readonly logger = new Logger(ImageStorageService.name);
  private readonly enabled: boolean;

  constructor(private readonly config: ConfigService) {
    this.enabled = this.config.getOrThrow<boolean>('cloudinary.enabled');

    if (this.enabled) {
      cloudinary.config({
        cloud_name: this.config.getOrThrow<string | undefined>('cloudinary.cloudName'),
        api_key: this.config.getOrThrow<string | undefined>('cloudinary.apiKey'),
        api_secret: this.config.getOrThrow<string | undefined>('cloudinary.apiSecret'),
        secure: true,
      });
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /** Upload one validated image buffer. Throws 503 when storage is not configured. */
  async upload(buffer: Buffer, folder = 'store/products'): Promise<StoredImage> {
    this.assertEnabled();

    const result = await new Promise<UploadApiResponse>((resolve, reject) => {
      let settled = false;

      // Resolve or reject exactly once: the provider callback and the timeout can
      // both be in flight, and whichever loses must be ignored.
      const finish = (complete: () => void) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        complete();
      };

      const stream = cloudinary.uploader.upload_stream(
        {
          folder,
          resource_type: 'image',
          // Keeps originals small and serves a modern format downstream.
          transformation: [
            { width: 1600, height: 1600, crop: 'limit' },
            { quality: 'auto:good', fetch_format: 'auto' },
          ],
        },
        (error, uploaded) => {
          if (error || !uploaded) {
            // Reject with an `Error` (never a bare object): the caller wraps
            // `error.message`, and an unhandled non-Error rejection loses the
            // stack trace that would explain the failure.
            finish(() =>
              reject(
                error instanceof Error
                  ? error
                  : new Error(typeof error === 'string' ? error : 'Cloudinary returned no result'),
              ),
            );
            return;
          }
          finish(() => resolve(uploaded));
        },
      );

      // `timer` is declared after the callback that reads it, which is safe:
      // both the provider callback and this timeout fire asynchronously, once the
      // whole statement below has run.
      const timer = setTimeout(() => {
        // Abort the request instead of only giving up on the promise: an
        // abandoned socket is exactly the resource this timeout exists to free.
        stream.destroy(new Error('Cloudinary upload exceeded its time budget'));
        finish(() => reject(new Error('انتهت مهلة رفع الصورة (10 ثوانٍ). حاول مرة أخرى.')));
      }, UPLOAD_TIMEOUT_MS);

      stream.end(buffer);
    });

    return { imageUrl: result.secure_url, publicId: result.public_id };
  }

  /**
   * Delete an asset.
   *
   * Best effort on purpose: a failure here must not block removing an image row
   * the owner has already asked to delete. The consequence of a failure is one
   * orphaned asset in the provider's account, which is logged for cleanup —
   * not a broken product.
   */
  async delete(publicId: string | null | undefined): Promise<void> {
    if (!publicId) {
      return;
    }

    if (!this.enabled) {
      // The asset lives in a provider we are not configured for; nothing to do.
      return;
    }

    try {
      await cloudinary.uploader.destroy(publicId, { resource_type: 'image' });
    } catch (error) {
      this.logger.warn(
        `Could not delete Cloudinary asset "${publicId}": ${(error as Error).message}`,
      );
    }
  }

  private assertEnabled(): void {
    if (!this.enabled) {
      throw new ServiceUnavailableException(
        'Image uploads are not configured on this server. Set CLOUDINARY_CLOUD_NAME, ' +
          'CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET, or attach an image by URL instead.',
      );
    }
  }
}
