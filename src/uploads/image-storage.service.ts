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
            reject(
              error instanceof Error
                ? error
                : new Error(typeof error === 'string' ? error : 'Cloudinary returned no result'),
            );
            return;
          }
          resolve(uploaded);
        },
      );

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
